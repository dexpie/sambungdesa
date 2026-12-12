import test from 'node:test';
import assert from 'node:assert/strict';
import {BULLETINS,DUSUN,acknowledge,dashboard,initialState,publishB} from '../public/domain.mjs';
const first='2026-12-10T08:15:00+07:00',second='2026-12-10T09:15:00+07:00',later='2026-12-10T09:30:00+07:00';
const row=(state,id)=>dashboard(state).rows.find(r=>r.id===id);
test('A aktif, dua versi, tiga dusun, belum ada konfirmasi',()=>{
 const s=initialState(); assert.equal(s.active,'A');
 assert.deepEqual(BULLETINS.map(b=>b.id),['A','B']);assert.deepEqual(DUSUN.map(d=>d.id),['utara','tengah','selatan']);
 assert.deepEqual(dashboard(s).counts,{current:0,old:0,none:3});
 assert.ok(dashboard(s).rows.every(r=>r.currentAt===null&&r.previousAt===null));
 assert.notEqual(s.acknowledgements.A,initialState().acknowledgements.A);
});
test('A 3/3, B awalnya 0/3, B 2/3 menyisakan Selatan di A',()=>{
 const start=initialState();
 const allA=DUSUN.reduce((s,d)=>acknowledge(s,d.id,'A',first),start);
 assert.deepEqual(dashboard(allA).counts,{current:3,old:0,none:0});
 const activeB=publishB(allA); assert.deepEqual(dashboard(activeB).counts,{current:0,old:3,none:0});
 const twoB=acknowledge(acknowledge(activeB,'utara','B',second),'tengah','B',second);
 assert.deepEqual(dashboard(twoB).counts,{current:2,old:1,none:0});
 assert.deepEqual(row(twoB,'selatan'),{id:'selatan', name:'Dusun Selatan',status:'old',currentAt:null,previousAt:first});
 assert.equal(row(twoB,'utara').currentAt,second); assert.equal(row(twoB,'utara').previousAt,first);
 assert.deepEqual(start,initialState());assert.deepEqual(activeB.acknowledgements.B,{});assert.equal(publishB(twoB),twoB);
});
test('A terlambat tidak dihitung untuk B dan tidak menurunkan status B',()=>{
 let s=publishB(initialState());s=acknowledge(s,'utara','A',second);s=acknowledge(s,'tengah','B',second);
 s=acknowledge(s,'tengah','A',later);
 assert.deepEqual(dashboard(s).counts,{current:1,old:1,none:1});
 assert.equal(row(s,'utara').status,'old');assert.equal(row(s,'utara').currentAt,null);
 assert.equal(row(s,'tengah').currentAt,second);assert.equal(row(s,'tengah').previousAt,later);
 assert.equal(row(s,'selatan').status,'none');assert.equal(row(acknowledge(s,'utara','B',later),'utara').previousAt,second);
});
test('konfirmasi ganda mempertahankan waktu pertama untuk masing-masing versi',()=>{
 const a=acknowledge(initialState(),'selatan','A',first);assert.equal(acknowledge(a,'selatan','A',later),a);
 const b=acknowledge(publishB(a),'selatan','B',second);assert.equal(acknowledge(b,'selatan','B',later),b);
 assert.equal(row(b,'selatan').previousAt,first);assert.equal(row(b,'selatan').currentAt,second);
});
test('versi belum diterbitkan, ID asing, dan timestamp tidak valid ditolak',()=>{
 const s=initialState();
 for(const id of ['asing','__proto__','',null])assert.throws(()=>acknowledge(s,id,'A',first),/Dusun/);
 for(const id of ['C','a','',null])assert.throws(()=>acknowledge(s,'utara',id,first),/Versi/);
 assert.throws(()=>acknowledge(s,'utara','B',first),/belum terbit/);
 for(const at of ['',null,'kemarin','2026-02-30T12:00:00Z','2026-12-10T08:15:00'])assert.throws(()=>acknowledge(s,'utara','A',at),/Waktu/);
 assert.deepEqual(s,initialState());
});
