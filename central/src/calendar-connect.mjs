import {readFileSync,writeFileSync,renameSync,chmodSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {randomBytes,randomUUID,createHash,timingSafeEqual} from 'node:crypto';

export const CALENDAR_SCOPE='https://www.googleapis.com/auth/calendar.events.readonly';
const text=(value,max)=>{if(typeof value!=='string'||!value.trim()||value.length>max||/[\x00-\x20\x7f]/.test(value))throw Error('Configuração de autorização inválida.');return value;};
const equal=(a,b)=>typeof a==='string'&&typeof b==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const sha=value=>createHash('sha256').update(JSON.stringify(value??null)).digest('hex');
const read=file=>{try{return JSON.parse(readFileSync(file,'utf8'));}catch(e){if(e.code==='ENOENT')return {};throw Error('Configuração privada ilegível; arquivo preservado.');}};
const write=(file,data)=>{const tmp=file+'.'+randomUUID()+'.tmp';try{writeFileSync(tmp,JSON.stringify(data),{mode:0o600,flag:'wx'});renameSync(tmp,file);chmodSync(file,0o600);}finally{try{unlinkSync(tmp);}catch{}}};
export function calendarRedirect(value){
 const u=new URL(value);if(u.username||u.password||u.hash||u.search||u.pathname!=='/oauth/calendar/callback'||!(u.protocol==='https:'||u.protocol==='http:'&&['127.0.0.1','localhost'].includes(u.hostname)))throw Error('Use um retorno HTTPS ou localhost terminado em /oauth/calendar/callback.');return u.href;
}
async function tokenJSON(response){let n=0;const parts=[];for await(const part of response.body||[]){n+=part.length;if(n>65536)throw Error('Resposta de autorização inválida.');parts.push(part);}try{return JSON.parse(Buffer.concat(parts));}catch{throw Error('Resposta de autorização inválida.');}}
export class CalendarConnect {
 constructor(dir,store,{fetcher=fetch,clock=Date.now}={}){this.file=join(dir,'calendar-connect.private.json');this.integrationsFile=join(dir,'integrations.private.json');Object.assign(this,{store,fetcher,clock});this.flows=new Map();}
 status(){const app=read(this.file),c=read(this.integrationsFile).calendar;return {applicationConfigured:!!app.clientId,redirectUri:app.redirectUri||null,connected:!!c?.enabled,needsAuthorization:c?.oauth?.needsAuthorization===true,ownerProfileId:c?.ownerProfileId||null,scope:CALENDAR_SCOPE};}
 configure({clientId,clientSecret,redirectUri}){text(clientId,1024);text(clientSecret,4096);redirectUri=calendarRedirect(redirectUri);this.flows.clear();write(this.file,{clientId,clientSecret,redirectUri,revision:randomUUID()});return this.status();}
 owner(id){const p=this.store.snapshot().profiles.find(p=>p.id===id);if(!p||p.role==='child')throw Error('Escolha um perfil adulto para conectar sua agenda.');return p;}
 prune(){for(const [state,f] of this.flows)if(f.until<=this.clock())this.flows.delete(state);}
 begin({profileId,browserNonce,redirectUri}){
  this.owner(profileId);if(!/^[A-Za-z0-9_-]{43}$/.test(browserNonce||''))throw Error('Abra novamente o painel de manutenção.');
  const app=read(this.file);if(!app.clientId)throw Error('Configure primeiro a aplicação Google.');if(app.redirectUri!==calendarRedirect(redirectUri))throw Error('O endereço de retorno precisa coincidir com o painel atual e com o cadastro no Google.');
  this.prune();if(this.flows.size>=8)throw Error('Há autorizações pendentes. Aguarde ou cancele antes de tentar novamente.');
  // Supersede an earlier flow from this browser, never an authorization in another browser.
  for(const [key,f] of this.flows)if(equal(f.nonce,browserNonce))this.flows.delete(key);
  const state=randomBytes(32).toString('base64url'),verifier=randomBytes(48).toString('base64url');
  this.flows.set(state,{profileId,nonce:browserNonce,verifier,app,until:this.clock()+600000,previous:sha(read(this.integrationsFile).calendar)});
  const url=new URL('https://accounts.google.com/o/oauth2/v2/auth');url.search=new URLSearchParams({client_id:app.clientId,redirect_uri:app.redirectUri,response_type:'code',scope:CALENDAR_SCOPE,access_type:'offline',prompt:'consent',state,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'});
  return {authorizationUrl:url.href,expiresInSeconds:600};
 }
 async finish({state,code,error,browserNonce}){
  this.prune();const f=this.flows.get(state);if(!f||!equal(f.nonce,browserNonce))throw Error('Autorização expirada ou aberta em outro navegador. Recomece pelo painel.');this.flows.delete(state);
  if(error)throw Error('A conexão com a Agenda não foi autorizada.');text(code,4096);this.owner(f.profileId);
  if(read(this.file).revision!==f.app.revision||sha(read(this.integrationsFile).calendar)!==f.previous)throw Error('A configuração mudou. Recomece a autorização.');
  let r;try{r=await this.fetcher('https://oauth2.googleapis.com/token',{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:f.app.clientId,client_secret:f.app.clientSecret,code,redirect_uri:f.app.redirectUri,grant_type:'authorization_code',code_verifier:f.verifier})});}catch{throw Error('Não consegui concluir a autorização. Tente novamente pelo painel.');}
  const data=await tokenJSON(r);if(!r.ok)throw Error('O Google não concluiu a autorização. Recomece pelo painel.');
  if(typeof data.access_token!=='string'||!data.access_token||data.access_token.length>8192||typeof data.refresh_token!=='string'||!data.refresh_token||data.refresh_token.length>4096||String(data.token_type).toLowerCase()!=='bearer'||!Number.isInteger(data.expires_in)||data.expires_in<60||data.expires_in>86400||!String(data.scope||'').split(' ').includes(CALENDAR_SCOPE))throw Error('Permissão de leitura ou renovação ausente. Recomece e autorize a consulta da Agenda.');
  const owner=this.owner(f.profileId),all=read(this.integrationsFile);if(read(this.file).revision!==f.app.revision||sha(all.calendar)!==f.previous)throw Error('A configuração mudou. Nenhuma conexão foi substituída.');
  all.calendar={enabled:true,connectionId:randomUUID(),calendarId:'primary',ownerProfileId:f.profileId,token:data.access_token,oauth:{clientId:f.app.clientId,clientSecret:f.app.clientSecret,refreshToken:data.refresh_token,expiresAt:this.clock()+data.expires_in*1000,needsAuthorization:false}};write(this.integrationsFile,all);return {connected:true,profileName:owner.name};
 }
 cancel(browserNonce){for(const [k,f] of this.flows)if(equal(f.nonce,browserNonce))this.flows.delete(k);return {cancelled:true};}
 async disconnect(){this.flows.clear();const all=read(this.integrationsFile),token=all.calendar?.oauth?.refreshToken||all.calendar?.token;all.calendar={enabled:false};write(this.integrationsFile,all);let remoteRevoked=!token;
  if(token)try{const r=await this.fetcher('https://oauth2.googleapis.com/revoke',{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({token})});remoteRevoked=r.ok;await r.body?.cancel();}catch{}
  return {localRemoved:true,remoteRevoked,message:remoteRevoked?'Agenda desconectada.':'AIA removeu o acesso local. Confira também as permissões da aplicação na sua Conta Google.'};
 }
}
