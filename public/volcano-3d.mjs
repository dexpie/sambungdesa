import * as THREE from '/vendor/three/three.module.js';
import { OrbitControls } from '/vendor/three/OrbitControls.js';
import { formatDurationId, sampleFlowFrontAtTime, terrainHeightMeters } from './volcano-sim.mjs';

const HALF_WORLD = 16;
const GRID_SEGMENTS = 112;
const BEDROCK_Y = -2.0;

function elevMetersToWorld(elevM, profile) {
  const extentM = Math.max(8000, (profile.extentKm || 18) * 1000);
  const meterToWorld = (HALF_WORLD / (extentM * 0.5)) * 2.55;
  return (elevM - (profile.baseM ?? 280)) * meterToWorld;
}

function kmToWorld(km, profile) {
  return (km / Math.max(4, profile.extentKm || 18)) * HALF_WORLD;
}

function mixHex(a, b, t) {
  const color = new THREE.Color(a);
  return color.lerp(new THREE.Color(b), Math.max(0, Math.min(1, t)));
}

function disposeGroup(group) {
  while (group.children.length > 0) {
    const child = group.children[0];
    group.remove(child);
    child.traverse(node => {
      if (node.geometry) node.geometry.dispose();
      if (node.material) {
        if (Array.isArray(node.material)) node.material.forEach(m => m.dispose());
        else node.material.dispose();
      }
    });
  }
}

export function createVolcano3DView({ canvas, labelLayer, onSelectTarget, onHoverChange }) {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  } catch {
    return { supported: false, updateScenario() {}, setTimeHours() {}, setCutaway() {}, setCameraView() {}, setVisible() {}, dispose() {} };
  }

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#090a0d');
  scene.fog = new THREE.FogExp2('#090a0d', 0.0155);

  const camera = new THREE.PerspectiveCamera(42, 16 / 9, 0.1, 200);
  camera.position.set(-19.5, 16.5, 22.0);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.075;
  controls.maxPolarAngle = Math.PI * 0.465;
  controls.minPolarAngle = 0.08;
  controls.minDistance = 8;
  controls.maxDistance = 52;
  controls.target.set(0, 1.4, 0);

  // Authoritative lighting rig: bright directional key + opposite fill + obsidian sky + warm crater light
  const hemiLight = new THREE.HemisphereLight('#94a3b8', '#14151a', 1.25);
  scene.add(hemiLight);

  const keyLight = new THREE.DirectionalLight('#f8fafc', 2.05);
  keyLight.position.set(-22, 26, 18);
  scene.add(keyLight);

  const rimLight = new THREE.DirectionalLight('#93c5fd', 0.85);
  rimLight.position.set(22, 12, -18);
  scene.add(rimLight);

  const frontFill = new THREE.DirectionalLight('#fed7aa', 0.55);
  frontFill.position.set(0, 14, 24);
  scene.add(frontFill);

  const craterLight = new THREE.PointLight('#f97316', 24, 18, 1.5);
  craterLight.position.set(0, 4.5, 0);
  scene.add(craterLight);

  const frontLight = new THREE.PointLight('#fbbf24', 0, 8, 1.8);
  scene.add(frontLight);

  // Subtle base grid frame below edifice
  const gridHelper = new THREE.GridHelper(HALF_WORLD * 2, 16, '#27272e', '#18181d');
  gridHelper.position.y = BEDROCK_Y;
  scene.add(gridHelper);

  const terrainGroup = new THREE.Group();
  const overlayGroup = new THREE.Group();
  const cutawayGroup = new THREE.Group();
  const flowGroup = new THREE.Group();
  const pinGroup = new THREE.Group();
  scene.add(terrainGroup, overlayGroup, cutawayGroup, flowGroup, pinGroup);

  let currentScenario = null;
  let currentSimHours = 0;
  let cutawayEnabled = false;
  let cutSignX = 1;
  let cutSignZ = -1;
  let selectedTargetId = null;
  let isVisible = false;
  let rafId = null;
  const startClock = performance.now();

  const streamEntries = [];
  const pinEntries = [];
  const projVec = new THREE.Vector3();

  function pickCutawayQuadrant(profile) {
    const candidates = [
      [1, -1],
      [-1, 1],
      [-1, -1],
      [1, 1],
    ];
    const targets = profile?.targets ?? [];
    let best = candidates[0];
    let bestScore = Infinity;
    for (const [sx, sz] of candidates) {
      const hits = targets.filter(t => t.xKm * sx > 0.1 && t.zKm * sz > 0.1).length;
      if (hits < bestScore) {
        bestScore = hits;
        best = [sx, sz];
      }
    }
    cutSignX = best[0];
    cutSignZ = best[1];
  }

  function inCutaway(xKm, zKm) {
    return cutawayEnabled && xKm * cutSignX > 0 && zKm * cutSignZ > 0;
  }

  function buildTerrain() {
    disposeGroup(terrainGroup);
    disposeGroup(overlayGroup);
    disposeGroup(cutawayGroup);
    if (!currentScenario) return;

    const { profile } = currentScenario;
    pickCutawayQuadrant(profile);
    const n = GRID_SEGMENTS;
    const vertsPerSide = n + 1;
    const positions = new Float32Array(vertsPerSide * vertsPerSide * 3);
    const colors = new Float32Array(vertsPerSide * vertsPerSide * 3);
    const stepKm = (profile.extentKm * 2) / n;

    const getHeightAt = (row, col) => {
      const xKm = -profile.extentKm + col * stepKm;
      const zKm = -profile.extentKm + row * stepKm;
      return terrainHeightMeters(xKm, zKm, profile);
    };

    const gridElev = new Float32Array(vertsPerSide * vertsPerSide);

    for (let row = 0; row <= n; row++) {
      const zKm = -profile.extentKm + row * stepKm;
      const wz = kmToWorld(zKm, profile);
      for (let col = 0; col <= n; col++) {
        const xKm = -profile.extentKm + col * stepKm;
        const wx = kmToWorld(xKm, profile);
        const idx = row * vertsPerSide + col;
        const elevM = terrainHeightMeters(xKm, zKm, profile);
        gridElev[idx] = elevM;

        const rKm = Math.hypot(xKm, zKm);
        let wy = elevMetersToWorld(elevM, profile);
        if (inCutaway(xKm, zKm)) {
          wy = BEDROCK_Y + 0.02;
        }

        positions[idx * 3] = wx;
        positions[idx * 3 + 1] = wy;
        positions[idx * 3 + 2] = wz;

        // Smooth hypsometric basalt-to-ash gradient with subtle crater lava rim glow
        const reliefFrac = Math.max(0, Math.min(1, (elevM - profile.baseM) / Math.max(300, profile.summitM - profile.baseM)));
        let c;
        if (rKm < profile.craterRadiusKm * 0.92 && !inCutaway(xKm, zKm)) {
          const coreT = 1 - rKm / (profile.craterRadiusKm * 0.92);
          c = mixHex('#c2410c', '#fde047', Math.pow(coreT, 0.72));
        } else if (reliefFrac < 0.28) {
          c = mixHex('#181b21', '#222c26', reliefFrac / 0.28);
        } else if (reliefFrac < 0.65) {
          c = mixHex('#222c26', '#353741', (reliefFrac - 0.28) / 0.37);
        } else {
          c = mixHex('#353741', '#645853', (reliefFrac - 0.65) / 0.35);
        }

        colors[idx * 3] = c.r;
        colors[idx * 3 + 1] = c.g;
        colors[idx * 3 + 2] = c.b;
      }
    }

    const indices = [];
    for (let row = 0; row < n; row++) {
      for (let col = 0; col < n; col++) {
        const xKm = -profile.extentKm + (col + 0.5) * stepKm;
        const zKm = -profile.extentKm + (row + 0.5) * stepKm;
        if (inCutaway(xKm, zKm)) continue;

        const a = row * vertsPerSide + col;
        const b = a + 1;
        const c = a + vertsPerSide;
        const d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geom.setIndex(indices);
    geom.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.88,
      metalness: 0.08,
      flatShading: false,
    });
    const terrainMesh = new THREE.Mesh(geom, mat);
    terrainGroup.add(terrainMesh);

    // Position crater point light strictly above crater core
    const summitWy = elevMetersToWorld(getHeightAt(Math.floor(n / 2), Math.floor(n / 2)), profile);
    craterLight.position.set(0, summitWy + 1.2, 0);

    // Reference range rings around volcano (5 km, 10 km, 15 km clipped under extent)
    const ringSteps = [3, 6, 10, 15].filter(km => km < profile.extentKm * 0.92);
    for (const rKm of ringSteps) {
      const pts = [];
      const rW = kmToWorld(rKm, profile);
      const segs = 72;
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        const px = Math.cos(a) * rKm;
        const pz = Math.sin(a) * rKm;
        if (inCutaway(px, pz)) continue;
        const py = elevMetersToWorld(terrainHeightMeters(px, pz, profile), profile) + 0.06;
        pts.push(new THREE.Vector3(Math.cos(a) * rW, py, Math.sin(a) * rW));
      }
      if (pts.length > 3) {
        const rGeo = new THREE.BufferGeometry().setFromPoints(pts);
        const rMat = new THREE.LineBasicMaterial({ color: '#f97316', transparent: true, opacity: rKm <= 6 ? 0.34 : 0.18 });
        overlayGroup.add(new THREE.Line(rGeo, rMat));
      }
    }

    // Cutaway geological section walls + glowing magma reservoir + ascending conduit
    if (cutawayEnabled) {
      buildCutawayWalls(profile);
    }
  }

  function buildCutawayWalls(profile) {
    const segs = 48;
    const addWall = (axisX) => {
      const pos = [];
      const col = [];
      const idx = [];
      for (let i = 0; i <= segs; i++) {
        const km = (i / segs) * profile.extentKm;
        const xKm = axisX ? km * cutSignX : 0;
        const zKm = axisX ? 0 : km * cutSignZ;
        const elevM = terrainHeightMeters(xKm, zKm, profile);
        const wx = kmToWorld(xKm, profile);
        const wz = kmToWorld(zKm, profile);
        const wyTop = elevMetersToWorld(elevM, profile);

        pos.push(wx, wyTop, wz, wx, BEDROCK_Y, wz);
        // Stratified geological tephra/basalt wall tint
        col.push(0.32, 0.28, 0.27, 0.14, 0.15, 0.18);
      }
      for (let i = 0; i < segs; i++) {
        const a = i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        if (axisX) idx.push(a, b, c, c, b, d);
        else idx.push(a, c, b, c, d, b);
      }
      const wallGeo = new THREE.BufferGeometry();
      wallGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      wallGeo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      wallGeo.setIndex(idx);
      wallGeo.computeVertexNormals();
      const wallMat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.92,
        side: THREE.DoubleSide,
      });
      cutawayGroup.add(new THREE.Mesh(wallGeo, wallMat));
    };

    addWall(true);
    addWall(false);

    // Magma chamber dome under summit (in exposed quadrant)
    const craterWy = elevMetersToWorld(terrainHeightMeters(0, 0, profile), profile);
    const conduitH = Math.max(1.5, craterWy - (BEDROCK_Y + 0.8));

    const chamberMat = new THREE.MeshStandardMaterial({
      color: '#ea580c',
      emissive: '#f97316',
      emissiveIntensity: 1.55,
      roughness: 0.35,
    });
    const chamber = new THREE.Mesh(new THREE.SphereGeometry(2.1, 28, 20), chamberMat);
    chamber.scale.set(1.25, 0.72, 1.25);
    chamber.position.set(0, BEDROCK_Y + 0.55, 0);
    cutawayGroup.add(chamber);

    const conduit = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.58, conduitH, 20), chamberMat);
    conduit.position.set(0, BEDROCK_Y + 0.7 + conduitH * 0.5, 0);
    cutawayGroup.add(conduit);
  }

  function buildFlowsAndPins() {
    disposeGroup(flowGroup);
    disposeGroup(pinGroup);
    streamEntries.length = 0;
    pinEntries.length = 0;
    labelLayer.replaceChildren();
    if (!currentScenario) return;

    const { profile, regime, paths } = currentScenario;

    paths.forEach((path, index) => {
      const target = profile.targets.find(t => t.id === path.targetId);
      if (!target) return;

      const hiddenByCutaway = cutawayEnabled && target.xKm * cutSignX > 0.25 && target.zKm * cutSignZ > 0.25;
      const curvePts = path.waypoints.map(
        wp => new THREE.Vector3(kmToWorld(wp.xKm, profile), elevMetersToWorld(wp.elevM, profile) + 0.14, kmToWorld(wp.zKm, profile)),
      );
      const curve = new THREE.CatmullRomCurve3(curvePts);

      // Full valley reference trajectory line (subtle dashed/dim outline)
      const fullPts = curve.getPoints(64);
      const fullLineGeo = new THREE.BufferGeometry().setFromPoints(fullPts);
      const fullLineMat = new THREE.LineBasicMaterial({
        color: index === 0 ? '#fb923c' : '#cbd5e1',
        transparent: true,
        opacity: hiddenByCutaway ? 0.14 : (index === 0 ? 0.65 : 0.38),
      });
      flowGroup.add(new THREE.Line(fullLineGeo, fullLineMat));

      // Active advancing magma/lahar/APG flow tube with full geometry sliced via index drawRange
      const tubeGeo = new THREE.TubeGeometry(curve, 64, index === 0 ? 0.24 : 0.16, 8, false);
      const totalIdx = tubeGeo.index ? tubeGeo.index.count : 0;
      const tubeMat = new THREE.MeshStandardMaterial({
        color: regime.colorHex,
        emissive: regime.colorHex,
        emissiveIntensity: index === 0 ? 1.85 : 1.3,
        roughness: 0.3,
      });
      const tubeMesh = new THREE.Mesh(tubeGeo, tubeMat);
      tubeMesh.visible = !hiddenByCutaway;
      flowGroup.add(tubeMesh);

      // Advancing molten tip sphere
      const headMat = new THREE.MeshStandardMaterial({
        color: regime.tipColorHex,
        emissive: regime.tipColorHex,
        emissiveIntensity: 2.1,
        roughness: 0.2,
      });
      const headMesh = new THREE.Mesh(new THREE.SphereGeometry(index === 0 ? 0.28 : 0.2, 16, 12), headMat);
      headMesh.visible = false;
      flowGroup.add(headMesh);

      // Settlement beacon pin seated cleanly at valley endpoint outside crater rim
      const endWp = path.waypoints[path.waypoints.length - 1] ?? target;
      const txW = kmToWorld(endWp.xKm, profile);
      const tzW = kmToWorld(endWp.zKm, profile);
      const tyW = elevMetersToWorld(endWp.elevM, profile);

      const pinGroupItem = new THREE.Group();
      pinGroupItem.position.set(txW, hiddenByCutaway ? BEDROCK_Y + 0.08 : tyW, tzW);

      const pad = new THREE.Mesh(
        new THREE.RingGeometry(0.24, 0.36, 24),
        new THREE.MeshBasicMaterial({ color: '#4cc38a', side: THREE.DoubleSide, transparent: true, opacity: 0.85 }),
      );
      pad.rotation.x = -Math.PI / 2;
      pad.position.y = 0.04;

      const mast = new THREE.Mesh(
        new THREE.CylinderGeometry(0.04, 0.04, 0.9, 10),
        new THREE.MeshStandardMaterial({ color: '#cbd5e1', roughness: 0.4 }),
      );
      mast.position.y = 0.45;

      const orbMat = new THREE.MeshStandardMaterial({
        color: '#4cc38a',
        emissive: '#4cc38a',
        emissiveIntensity: 0.9,
        roughness: 0.25,
      });
      const orb = new THREE.Mesh(new THREE.SphereGeometry(0.19, 16, 12), orbMat);
      orb.position.y = 0.95;

      pinGroupItem.add(pad, mast, orb);
      pinGroup.add(pinGroupItem);

      // Crisp projected HTML label
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pin-label';
      btn.dataset.targetId = path.targetId;
      btn.innerHTML = `<span class="pin-name"></span><span class="pin-eta stamp"></span>`;
      btn.querySelector('.pin-name').textContent = path.name;
      btn.querySelector('.pin-eta').textContent = formatDurationId(path.etaHours);
      btn.addEventListener('click', () => {
        selectedTargetId = path.targetId;
        if (onSelectTarget) onSelectTarget(path.targetId);
      });
      labelLayer.append(btn);

      streamEntries.push({
        path,
        curve,
        tubeGeo,
        tubeMesh,
        totalIdx,
        headMesh,
        hiddenByCutaway,
        isPrimary: index === 0,
      });

      pinEntries.push({
        path,
        group: pinGroupItem,
        padMat: pad.material,
        orbMat,
        btn,
        anchorLocal: new THREE.Vector3(txW, (hiddenByCutaway ? BEDROCK_Y + 0.08 : tyW) + 1.15, tzW),
      });
    });

    applyTimeToMeshes();
  }

  function applyTimeToMeshes() {
    if (!currentScenario) return;
    let frontLightPlaced = false;

    for (const entry of streamEntries) {
      const sample = sampleFlowFrontAtTime(entry.path, currentSimHours);
      const frac = Math.max(0, Math.min(1, sample.progress));

      if (frac <= 0.002 || entry.hiddenByCutaway) {
        entry.tubeGeo.setDrawRange(0, 0);
        entry.headMesh.visible = false;
      } else {
        // Round to multiple of 48 indices per full tubular ring (radialSegments=8 * 6) for crisp end cap
        const ringStride = 48;
        const maxDraw = Math.floor((entry.totalIdx * frac) / ringStride) * ringStride;
        entry.tubeGeo.setDrawRange(0, Math.max(ringStride, Math.min(entry.totalIdx, maxDraw)));
        const pos = entry.curve.getPointAt(Math.min(1, Math.max(0.001, frac)));
        entry.headMesh.position.copy(pos);
        entry.headMesh.visible = !sample.reached;
        if (!frontLightPlaced && entry.isPrimary && !sample.reached) {
          frontLight.position.set(pos.x, pos.y + 0.65, pos.z);
          frontLight.intensity = 10;
          frontLightPlaced = true;
        }
      }

      const pin = pinEntries.find(p => p.path.targetId === entry.path.targetId);
      if (pin) {
        let colorHex = '#4cc38a';
        let badgeState = 'safe';
        if (sample.reached) {
          colorHex = '#ef4444';
          badgeState = 'arrived';
        } else if (frac > 0.35) {
          colorHex = '#fbbf24';
          badgeState = 'approaching';
        }
        pin.orbMat.color.set(colorHex);
        pin.orbMat.emissive.set(colorHex);
        pin.padMat.color.set(colorHex);
        pin.btn.dataset.state = badgeState;
        pin.btn.classList.toggle('is-selected', selectedTargetId === pin.path.targetId);
      }
    }

    if (!frontLightPlaced) frontLight.intensity = 0;
  }

  function updateProjectedLabels() {
    if (!pinEntries.length) return;
    const width = canvas.clientWidth || 1;
    const height = canvas.clientHeight || 1;

    const occupied=[];
    const bottom=height-(canvas.parentElement.querySelector('.map-hud-bl')?.offsetHeight || 0)-24;
    const top=(canvas.parentElement.querySelector('.map-hud-tl')?.offsetHeight || 0)+28;
    for (const pin of pinEntries) {
      projVec.copy(pin.anchorLocal).project(camera);
      if (projVec.z > 1 || projVec.z < -1) {
        pin.btn.hidden = true;
        continue;
      }
      const x = (projVec.x * 0.5 + 0.5) * width;
      const y = (-projVec.y * 0.5 + 0.5) * height;
      pin.btn.hidden=false;
      const half=pin.btn.offsetWidth/2, h=pin.btn.offsetHeight;
      const clampedX=Math.max(half+6,Math.min(width-half-6,x));
      const base=Math.min(bottom,Math.max(top+h,y));
      let clampedY;
      for(const shift of [0,1,-1,2,-2,3,-3,4,-4]){
        const candidate=base+shift*(h+6);
        if(candidate>bottom || candidate-h<top)continue;
        if(occupied.some(r=>Math.abs(r.x-clampedX)<r.half+half+5 && Math.abs(r.y-candidate)<Math.max(h,r.h)+4))continue;
        clampedY=candidate;
        break;
      }
      if(clampedY===undefined){pin.btn.hidden=true;continue;}
      occupied.push({x:clampedX,y:clampedY,half,h});
      pin.btn.style.transform = `translate3d(${clampedX.toFixed(1)}px, ${clampedY.toFixed(1)}px, 0) translate(-50%, -100%)`;
    }
  }

  function resizeToCanvas() {
    const parent = canvas.parentElement;
    if (!parent) return;
    const w = Math.max(200, parent.clientWidth);
    const h = Math.max(240, parent.clientHeight);
    const needResize = canvas.width !== Math.round(w * renderer.getPixelRatio()) || canvas.height !== Math.round(h * renderer.getPixelRatio());
    if (needResize) {
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    }
  }

  function renderFrame() {
    if (!isVisible) {
      rafId = null;
      return;
    }
    rafId = requestAnimationFrame(renderFrame);
    resizeToCanvas();
    controls.update();

    // Gentle thermal shimmer on crater glow (respects reduced motion by keeping base steady)
    const elapsed = (performance.now() - startClock) * 0.001;
    craterLight.intensity = 16 + Math.sin(elapsed * 2.2) * 2.5;

    renderer.render(scene, camera);
    updateProjectedLabels();
  }

  const ro = new ResizeObserver(() => {
    if (isVisible) {
      resizeToCanvas();
      renderer.render(scene, camera);
      updateProjectedLabels();
    }
  });
  if (canvas.parentElement) ro.observe(canvas.parentElement);

  return {
    supported: true,
    updateScenario(scenario, { selectedId = null, resetCamera = false } = {}) {
      const volcanoChanged = !currentScenario || currentScenario.profile.code !== scenario.profile.code;
      currentScenario = scenario;
      if (selectedId !== undefined) selectedTargetId = selectedId;
      buildTerrain();
      buildFlowsAndPins();
      if ((volcanoChanged || resetCamera) && !cutawayEnabled) {
        const targets = scenario.profile.targets ?? [];
        let sumX = 0;
        let sumZ = 0;
        for (const t of targets) {
          sumX += t.xKm;
          sumZ += t.zKm;
        }
        const mag = Math.hypot(sumX, sumZ);
        if (mag > 0.3) {
          const ux = sumX / mag;
          const uz = sumZ / mag;
          const ang = Math.atan2(uz, ux) + 0.85;
          camera.position.set(Math.cos(ang) * 28.0, 17.5, Math.sin(ang) * 28.0);
        } else {
          camera.position.set(-19.5, 16.5, 22.0);
        }
        controls.target.set(0, 1.3, 0);
        controls.update();
      }
      if (isVisible) {
        resizeToCanvas();
        renderer.render(scene, camera);
        updateProjectedLabels();
      }
    },
    setTimeHours(simHours) {
      currentSimHours = simHours;
      applyTimeToMeshes();
      if (isVisible) {
        renderer.render(scene, camera);
        updateProjectedLabels();
      }
    },
    setSelectedTarget(targetId) {
      selectedTargetId = targetId;
      applyTimeToMeshes();
    },
    setCutaway(enabled) {
      const next = Boolean(enabled);
      if (cutawayEnabled === next) return;
      cutawayEnabled = next;
      buildTerrain();
      buildFlowsAndPins();
      if (cutawayEnabled) {
        camera.position.set(cutSignX * 22.0, 12.5, cutSignZ * 22.0);
        controls.target.set(cutSignX * 0.4, 0.3, cutSignZ * 0.4);
      } else {
        camera.position.set(-19.5, 16.5, 22.0);
        controls.target.set(0, 1.3, 0);
      }
      controls.update();
    },
    setCameraView(mode) {
      if (mode === 'top') {
        camera.position.set(0.1, 31.0, 4.5);
        controls.target.set(0, 1.0, 0);
      } else if (mode === 'cutaway') {
        camera.position.set(cutSignX * 22.0, 12.5, cutSignZ * 22.0);
        controls.target.set(cutSignX * 0.4, 0.3, cutSignZ * 0.4);
      } else {
        camera.position.set(-19.5, 16.5, 22.0);
        controls.target.set(0, 1.3, 0);
      }
      controls.update();
    },
    setVisible(visible) {
      isVisible = Boolean(visible);
      if (isVisible) {
        resizeToCanvas();
        if (rafId === null) renderFrame();
      } else if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    },
    dispose() {
      isVisible = false;
      if (rafId !== null) cancelAnimationFrame(rafId);
      ro.disconnect();
      controls.dispose();
      disposeGroup(terrainGroup);
      disposeGroup(overlayGroup);
      disposeGroup(cutawayGroup);
      disposeGroup(flowGroup);
      disposeGroup(pinGroup);
      renderer.dispose();
    },
  };
}
