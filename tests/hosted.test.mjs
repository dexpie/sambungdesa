import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import handler from '../api/handler.mjs';

test('Vercel adapter: restricted QR, independent requests, stale updates and reset',async t=>{
  const actual=global.fetch;
  const secret=randomUUID();
  Object.assign(process.env,{SD_STAFF_KEY:secret,SUPABASE_URL:'https://example.supabase.co',SUPABASE_SERVICE_ROLE_KEY:randomUUID()});
  let row={epoch:randomUUID(),revision:0,session_data:null};
  let conflict=false;
  global.fetch=async (url,opts)=>{
    assert.equal(url.hostname,'example.supabase.co');
    if(opts.method==='PATCH'){
      if(conflict||url.searchParams.get('revision')!=='eq.'+row.revision)return Response.json([]);
      row=JSON.parse(opts.body);
    }
    return Response.json([row]);
  };
  const app=createServer(handler);
  app.listen(0,'127.0.0.1');await once(app,'listening');
  t.after(()=>{global.fetch=actual;app.close()});
  async function call(route,body,admin=false,status=200){
    const r=await actual('http://127.0.0.1:'+app.address().port+'/api/handler?sdpath='+route,{
      method:body?'POST':'GET',headers:{'Content-Type':'application/json',Authorization:admin?'Bearer '+secret:''},body:JSON.stringify(body)});
    const data=await r.json();
    assert.equal(r.status,status,route+' '+(data.error??''));
    return data;
  }
  assert.equal((await call('access')).admin,false);
  await call('simulation/reset',{},false,403);
  await call('simulation/invite',{dusunId:'utara'},false,403);
  const {token}=await call('simulation/invite',{dusunId:'utara'},true);
  const ack={token,dusunId:'utara',version:'A'};
  await call('simulation/ack',{...ack,dusunId:'selatan'},false,403);
  await call('simulation/ack',{...ack,token:token+'x'},false,403);
  conflict=true;
  await call('simulation/ack',ack,false,409);
  conflict=false;
  await call('simulation/ack',ack);
  assert.equal((await call('receipt',{token})).received,true);
  assert.equal((await call('simulation')).summary.counts.current,1);
  await call('simulation/publish',{version:'B'},true);
  await call('receipt',{token},false,410);
  await call('simulation/reset',{},true);
  await call('simulation/ack',ack,false,403);
});
