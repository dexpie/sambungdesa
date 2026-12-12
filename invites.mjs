import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';

export function invitations(secret = randomBytes(32)) {
  const sign = body => createHmac('sha256',secret).update(body).digest('base64url');
  return {
    issue(id,version,epoch) {
      const body=Buffer.from(JSON.stringify([id,version,epoch,Date.now()+1800000])).toString('base64url');
      return body+'.'+sign(body);
    },
    read(token,epoch) {
      if(typeof token!=='string'||token.length>1200) return null;
      const [body,sig,...extra]=token.split('.');
      if(extra.length||!sig||!/^[A-Za-z0-9_-]{43}$/.test(sig)||!timingSafeEqual(Buffer.from(sig),Buffer.from(sign(body)))) return null;
      const [id,version,generation,expires]=JSON.parse(Buffer.from(body,'base64url'));
      return generation===epoch && expires>Date.now()?{id,version}:null;
    }
  };
}
