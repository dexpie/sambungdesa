import {createApp} from '../server.mjs';
import {createPublicMagmaService} from '../magma-public.mjs';
const publicMagma=createPublicMagmaService();

export default async function handler(req,res){
  res.setHeader('Cache-Control','no-store');
  const fail=()=>{res.statusCode=503;res.setHeader('Content-Type','application/json');res.end(JSON.stringify({error:'Penyimpanan demo belum tersedia.'}));};
  try{
    const {SD_STAFF_KEY:secret,SUPABASE_URL:base,SUPABASE_SERVICE_ROLE_KEY:key}=process.env;
    if(!secret||secret.length<32||!key||!/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(base))return fail();
    const u=new URL(req.url,'https://localhost');
    const route=u.searchParams.get('sdpath') || u.pathname.slice(5);
    if(!/^[a-z0-9/-]+$/.test(route))return fail();
    u.searchParams.delete('sdpath');
    req.url='/api/'+route+u.search;
    const endpoint=new URL('/rest/v1/sambung_desa_demo?id=eq.1',base);
    async function rows(payload){
      const r=await fetch(endpoint,{method:payload?'PATCH':'GET',
        headers:{apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json',Prefer:'return=representation'},
        signal:AbortSignal.timeout(6000),redirect:'error',cache:'no-store',
        body:payload?JSON.stringify(payload):undefined});
      if(!r.ok) throw Error('storage');
      return r.json();
    }
    const needState=/^(simulation|receipt|public\/impact)(\/|$)/.test(route);
    const row=needState?(await rows())[0]:{};
    if(!row)return fail();
    const hosted={secret,epoch:row.epoch,revision:row.revision,
      async commit(session,epoch){
        endpoint.searchParams.set('revision','eq.'+row.revision);
        return (await rows({session_data:session,epoch,revision:row.revision+1})).length===1;
      }};
    const app=createApp({hosted,initialSavedState:row.session_data,publicMagma});
    await app.listeners('request')[0](req,res);
  }catch{if(!res.headersSent)fail();else res.end();}
}
