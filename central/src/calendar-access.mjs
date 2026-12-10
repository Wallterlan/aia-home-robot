import {readFileSync,writeFileSync,renameSync,chmodSync} from 'node:fs';import {randomUUID} from 'node:crypto';
const flights=new Map();
export function validateOAuth(raw){
 if(!raw||['clientId','clientSecret','refreshToken'].some(k=>typeof raw[k]!=='string'||!raw[k]||raw[k].length>4096))throw Error('Credenciais OAuth incompletas.');
 return {clientId:raw.clientId,clientSecret:raw.clientSecret,refreshToken:raw.refreshToken,expiresAt:Number.isFinite(raw.expiresAt)?raw.expiresAt:0,needsAuthorization:raw.needsAuthorization===true};
}
export class CalendarAccess{
 constructor(file,{fetcher=fetch,clock=Date.now}={}){Object.assign(this,{file,fetcher,clock});}
 read(){const c=JSON.parse(readFileSync(this.file)).calendar;if(!c?.enabled)throw Error('Agenda desativada.');return c;}
 save(expected,patch){const all=JSON.parse(readFileSync(this.file)),now=all.calendar;if(!now?.enabled||now.oauth?.clientId!==expected.oauth.clientId||now.oauth?.refreshToken!==expected.oauth.refreshToken)throw Error('A configuração da agenda mudou.');all.calendar={...now,...patch};const tmp=this.file+'.'+randomUUID()+'.tmp';writeFileSync(tmp,JSON.stringify(all),{flag:'wx',mode:0o600});renameSync(tmp,this.file);chmodSync(this.file,0o600);}
 async get(signal,{force=false}={}){
  signal?.throwIfAborted();const c=this.read();if(!c.oauth)return c.token;
  const o=validateOAuth(c.oauth);if(o.needsAuthorization)throw Error('Reconecte a conta Google para consultar a agenda.');
  if(!force&&c.token&&o.expiresAt>this.clock()+60000)return c.token;
  if(!flights.has(this.file)){
   const promise=(async()=>{
    let r;try{r=await this.fetcher('https://oauth2.googleapis.com/token',{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:o.clientId,client_secret:o.clientSecret,refresh_token:o.refreshToken,grant_type:'refresh_token'})});}catch{throw Error('Não consegui renovar a conexão da agenda.');}
    let size=0,parts=[];for await(const part of r.body){size+=part.length;if(size>65536)throw Error('Resposta de autorização inválida.');parts.push(part);}let data;try{data=JSON.parse(Buffer.concat(parts));}catch{throw Error('Resposta de autorização inválida.');}
    if(!r.ok){if(data.error==='invalid_grant'){this.save(c,{oauth:{...o,needsAuthorization:true}});throw Error('Reconecte a conta Google para consultar a agenda.');}throw Error('A autorização da agenda está indisponível.');}
    if(typeof data.access_token!=='string'||!data.access_token||data.access_token.length>8192||!Number.isInteger(data.expires_in)||data.expires_in<60||data.expires_in>86400||String(data.token_type).toLowerCase()!=='bearer')throw Error('Resposta de autorização inválida.');
    const next={...o,expiresAt:this.clock()+data.expires_in*1000,needsAuthorization:false};if(data.refresh_token)next.refreshToken=validateOAuth({...o,refreshToken:data.refresh_token}).refreshToken;
    this.save(c,{token:data.access_token,oauth:next});return data.access_token;
   })();flights.set(this.file,promise);promise.finally(()=>{if(flights.get(this.file)===promise)flights.delete(this.file);}).catch(()=>{});
  }
  const token=await flights.get(this.file);signal?.throwIfAborted();return token;
 }
}
