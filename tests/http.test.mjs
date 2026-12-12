import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server.mjs';
test('HTTP: posko melihat A saja, B dua dusun, konfirmasi lama tidak diwariskan',async t=>{
 const server=createApp({now:()=> '2026-12-10T09:00:00.000Z'});
 server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
 const origin='http://127.0.0.1:'+server.address().port;
 const read=async()=>await (await fetch(origin+'/api/simulation')).json();
 const post=(name,payload)=>fetch(origin+'/api/simulation/'+name,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
 assert.match(await (await fetch(origin)).text(),/Mode simulasi/);
 assert.equal((await fetch(origin+'/app.mjs')).status,200);
 assert.equal((await read()).state.active,'A');
 assert.equal((await post('ack',{dusunId:'utara',version:'B'})).status,409);
 for(const dusunId of ['utara','tengah','selatan']) assert.equal((await post('ack',{dusunId,version:'A'})).status,200);
 assert.equal((await read()).summary.counts.current,3);
 await post('publish',{version:'B'});assert.deepEqual((await read()).summary.counts,{current:0,old:3,none:0});
 for(const dusunId of ['utara','tengah']) await post('ack',{dusunId,version:'B'});
 const s=await read();assert.deepEqual(s.summary.counts,{current:2,old:1,none:0});
 assert.deepEqual(s.summary.rows.filter(r=>r.status==='old').map(r=>r.id),['selatan']);
 assert.ok(s.state.acknowledgements.A.selatan);assert.ok(!s.state.acknowledgements.B.selatan);
 await post('reset',{});await post('publish',{version:'B'});
 await post('ack',{dusunId:'selatan',version:'A'});
 assert.deepEqual((await read()).summary.counts,{current:0,old:1,none:2});
 assert.equal((await post('ack',{dusunId:'lain',version:'A'})).status,400);
});
test('Identical MAGMA reference keeps B receipts, revised content or new ID clears them', async t => {
  const server = createApp();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const post = async (route, payload) => {
    const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/simulation/' + route, {
      method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(payload)
    });
    assert.equal(res.status, 200);
    return res.json();
  };
  const ref = {refId:'demo-1', title:'Ranum', summary:'Latihan'};
  const ack = () => post('ack', {dusunId:'utara', version:'B'});
  await post('reference', ref);
  const first = await ack();
  assert.equal(first.summary.counts.current, 1);
  assert.deepEqual((await post('reference', ref)).state, first.state);
  ref.summary = 'Revisi latihan';
  assert.equal((await post('reference', ref)).summary.counts.current, 0);
  await ack();
  assert.equal((await post('reference', {...ref, refId:'demo-2'})).summary.counts.current, 0);
});
