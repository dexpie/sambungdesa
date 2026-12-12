// Data fiktif untuk latihan; tidak bersumber dari MAGMA.
const records=(items)=>Object.freeze(items.map(item=>Object.freeze(item)));
export const DUSUN=records([
 {id:'utara',name:'Dusun Utara'},
 {id:'tengah',name:'Dusun Tengah'},
 {id:'selatan',name:'Dusun Selatan'},
]);
export const BULLETINS=records([
 {id:'A',title:'Buletin awal posko',issuedAt:'2026-12-10T08:00:00+07:00',summary:'Simulasi: posko membagikan pembaruan pertama dalam latihan komunikasi desa. Setiap dusun dapat mencatat penerimaan versi A.'},
 {id:'B',title:'Pembaruan buletin posko',issuedAt:'2026-12-10T09:00:00+07:00',summary:'Simulasi: posko membagikan pembaruan kedua. Penerimaan versi B dicatat terpisah; konfirmasi versi A tetap tersimpan.'},
]);
export function initialState(){return {active:'A',acknowledgements:{A:{},B:{}}};}
export function publishB(state){return state.active==='B'?state:{...state,active:'B'};}
function assertTimestamp(value){
 const match=typeof value==='string'&&/^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
 if(!match||!Number.isFinite(Date.parse(value))||new Date(match[1]+'T00:00:00Z').toISOString().slice(0,10)!==match[1])throw new TypeError('Waktu konfirmasi harus berupa tanggal ISO dengan zona waktu.');
}
export function acknowledge(state,dusunId,version,at){
 if(!DUSUN.some(({id})=>id===dusunId))throw new RangeError('Dusun tidak dikenal.');
 if(!BULLETINS.some(({id})=>id===version))throw new RangeError('Versi buletin tidak dikenal.');
 if(version==='B'&&state.active!=='B')throw new RangeError('Buletin B belum terbit.');
 assertTimestamp(at);
 const receipts=state.acknowledgements[version];
 if(Object.hasOwn(receipts,dusunId))return state;
 return {...state,acknowledgements:{...state.acknowledgements,[version]:{...receipts,[dusunId]:at}}};
}
export function dashboard(state){
 const {active,acknowledgements}=state,counts={current:0,old:0,none:0};
 const rows=DUSUN.map(({id,name})=>{
  const currentAt=acknowledgements[active][id]??null;
  const previousAt=active==='B'?acknowledgements.A[id]??null:null;
  const status=currentAt!==null?'current':previousAt!==null?'old':'none';
  counts[status]++;
  return {id,name,status,currentAt,previousAt};
 });
 return {active,rows,counts};
}
