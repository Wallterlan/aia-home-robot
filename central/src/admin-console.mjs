import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {centralURL} from './device-session-client.mjs';
import {validEmailAuthorizationURL} from './email.mjs';
const files={'/':'maintenance.html','/maintenance.js':'maintenance.js','/maintenance.css':'maintenance.css','/diagnostics.mjs':'diagnostics.mjs'};
const actions=new Set(['email/configure','email/begin','email/cancel','email/disconnect','printer/configure','calendar/configure','calendar/begin','calendar/cancel','calendar/disconnect','reading/add','reading/remove','reading/bind','reading/routine']);
const same=(a,b)=>typeof a==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
export function buildAdminConsole({url,token,allowLoopback=false},{fetcher=fetch,clock=Date.now}={}){
 centralURL(url,{allowLoopback});if(typeof token!=='string'||token.length<32)throw Error('admin_credential_required');
 const sessions=new Map(),send=(res,status,data,type='application/json',extra={})=>res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",...extra}).end(type==='application/json'?JSON.stringify(data):data);
 async function remote(path,input){const response=await fetcher(new URL('/v2/admin/'+path,url),{method:input===undefined?'GET':'POST',redirect:'error',signal:AbortSignal.timeout(12000),headers:{Authorization:'Bearer '+token,...input!==undefined?{'Content-Type':'application/json'}:{}},...input!==undefined?{body:JSON.stringify(input)}:{}});let size=0,parts=[];for await(const p of response.body||[]){size+=p.length;if(size>150000)throw Error('Resposta muito grande.');parts.push(p);}const data=JSON.parse(Buffer.concat(parts));if(!response.ok)throw Error(data.error||'Central indisponível.');return data;}
 const server=createServer(async(req,res)=>{
  const host=req.headers.host,origin='http://'+host,valid=['127.0.0.1:'+server.address()?.port,'localhost:'+server.address()?.port];if(!valid.includes(host)||req.headers.origin&&req.headers.origin!==origin)return send(res,403,{error:'Abra o endereço local do painel.'});
  const u=new URL(req.url,origin),cookie=String(req.headers.cookie||'').split(/;\s*/).find(x=>x.startsWith('aia_maintenance='))?.split('=')[1];let session=sessions.get(cookie);
  for(const [id,s] of sessions)if(s.until<clock())sessions.delete(id);if(session?.until<clock())session=null;
  try{
   if(req.method==='GET'&&files[u.pathname]){
    if(!session){if(sessions.size>=32)return send(res,429,{error:'Feche as outras sessões e tente novamente mais tarde.'});const sid=randomBytes(24).toString('hex');session={csrf:randomBytes(24).toString('hex'),nonce:randomBytes(32).toString('base64url'),until:clock()+7200000,message:''};sessions.set(sid,session);res.setHeader('Set-Cookie',`aia_maintenance=${sid}; HttpOnly; SameSite=Lax; Path=/`);}
    const name=files[u.pathname];return send(res,200,readFileSync(fileURLToPath(new URL('../web/'+name,import.meta.url))),/\.(js|mjs)$/.test(name)?'text/javascript':name.endsWith('.css')?'text/css':'text/html; charset=utf-8');
   }
   if(!session)return send(res,401,{error:'Abra novamente o painel local. Nenhuma autorização foi concluída.'});
   if(req.method==='GET'&&u.pathname==='/oauth/calendar/callback'){
    try{await remote('calendar/finish',{state:u.searchParams.get('state'),code:u.searchParams.get('code'),error:u.searchParams.get('error'),browserNonce:session.nonce});session.message='Agenda conectada ao perfil escolhido.';}catch(e){session.message=e.message;}return send(res,303,'','text/plain',{Location:'/'});
   }
   const emailCallback=/^\/oauth\/email\/(gmail|outlook)\/callback$/.exec(u.pathname);
   if(req.method==='GET'&&emailCallback){try{await remote('email/finish',{provider:emailCallback[1],state:u.searchParams.get('state'),code:u.searchParams.get('code'),error:u.searchParams.get('error'),browserNonce:session.nonce});session.message='E-mail conectado ao perfil escolhido.';}catch(e){session.message=e.message;}return send(res,303,'','text/plain',{Location:'/'});}
   if(req.method==='GET'&&u.pathname==='/api/status')return send(res,200,{...await remote('status'),csrf:session.csrf,callbackUrl:origin+'/oauth/calendar/callback',emailCallbackBase:origin+'/oauth/email/',message:session.message});
   if(req.method!=='POST'||u.pathname!=='/api/action'||req.headers['content-type']!=='application/json'||!same(req.headers['x-aia-csrf'],session.csrf))return send(res,403,{error:'Atualize o painel antes de continuar.'});
   let size=0,parts=[];for await(const p of req){size+=p.length;if(size>16000)return send(res,413,{error:'Texto muito grande.'});parts.push(p);}const input=JSON.parse(Buffer.concat(parts));if(!actions.has(input.action))throw Error('Ação desconhecida.');const data={...input.data};
   if(input.action==='calendar/configure')data.redirectUri=origin+'/oauth/calendar/callback';
   if(input.action==='calendar/begin'){data.browserNonce=session.nonce;data.redirectUri=origin+'/oauth/calendar/callback';}
   if(input.action==='calendar/cancel')data.browserNonce=session.nonce;
   if(input.action.startsWith('email/')){if(!['gmail','outlook'].includes(data.provider))throw Error('Provedor inválido.');if(['email/configure','email/begin'].includes(input.action))data.redirectUri=origin+'/oauth/email/'+data.provider+'/callback';if(['email/begin','email/cancel'].includes(input.action))data.browserNonce=session.nonce;}
   const result=await remote(input.action,data);if(result.authorizationUrl&&!validEmailAuthorizationURL(result.authorizationUrl))throw Error('Endereço de autorização inválido.');
   session.message=result.message||'Alteração salva.';return send(res,200,result);
  }catch(e){return send(res,400,{error:e instanceof SyntaxError?'Resposta inválida.':e.code?'Não consegui acessar a central.':String(e.message||'Não consegui concluir.').slice(0,260)});}
 });return server;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{const port=Number(process.env.AIA_MAINTENANCE_PORT||8801);if(!Number.isInteger(port)||port<1024||port>65535)throw Error('port');const server=buildAdminConsole({url:process.env.AIA_CENTRAL_URL,token:process.env.AIA_ADMIN_TOKEN});server.listen(port,'127.0.0.1',()=>console.log(`Manutenção local da AIA: http://127.0.0.1:${port}`));const stop=()=>{server.close();server.closeAllConnections();};process.once('SIGINT',stop);process.once('SIGTERM',stop);server.on('error',()=>{console.error('Não foi possível abrir o painel local.');process.exitCode=1;});}catch{console.error('Configure o endereço HTTPS e uma credencial exclusiva de manutenção.');process.exitCode=1;}
}
