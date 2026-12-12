try {document.documentElement.dataset.theme = localStorage.getItem('sd-theme') === 'light' ? 'light' : 'dark';} catch {}
const $=id=>document.getElementById(id);
const token=location.hash.slice(1);
let details,pending=false,sending=false;
const fingerprint=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token)))).join('-');
const key='pending-'+fingerprint;
function remember(flag){
  pending=flag;
  try{if(flag)sessionStorage.setItem(key,'1');else sessionStorage.removeItem(key);}catch{}
}
async function post(path,payload){
  const res=await fetch('/api/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(10000)});
  const data=await res.json();
  if(!res.ok)throw Object.assign(new Error(data.error||'Coba lagi.'),{status:res.status});
  return data;
}
async function send(){
  if(sending||!details)return;
  sending=true;
  remember(true);
  $('ack').disabled=true;
  $('result').textContent='Mengirim ke posko…';
  try{
    await post('simulation/ack',{token,dusunId:details.dusunId,version:details.bulletin.id});
    remember(false);
    $('ack').hidden=true;
    $('result').textContent='Terima kasih. Posko telah mencatat penerimaanmu.';
  }catch(e){
    if([400,403,410].includes(e.status)){
      remember(false);$('ack').hidden=true;$('result').textContent='Tautan tidak berlaku. Minta QR terbaru dari posko.';
    }else{
      $('result').textContent='Belum ada balasan dari posko. Biarkan halaman ini terbuka. Kami akan mencoba lagi saat internet tersambung.';
      $('ack').textContent='Coba kirim lagi';$('ack').disabled=false;
    }
  }finally{sending=false}
}
$('ack').onclick=send;
window.addEventListener('online',()=>{if(pending)void send()});
try{
  details=await post('receipt',{token});
  const {name,bulletin:b,received}=details;
  $('name').textContent=name;
  $('version').textContent='Buletin '+b.id+' · '+b.title+' · '+new Date(b.issuedAt).toLocaleString('id-ID',{timeZone:'Asia/Jakarta'})+' WIB';
  $('summary').textContent=b.summary;
  $('ack').hidden=received;
  if(received){remember(false);$('result').textContent='Penerimaan sudah tercatat.';}
  else {try{if(sessionStorage.getItem(key))void send();}catch{}}
}catch(e){
  $('name').textContent='Tautan tidak dapat dibuka';
  $('result').textContent=e.status===410?'Minta QR terbaru dari posko.':'Periksa koneksi dan buka kembali tautan ini.';
}
