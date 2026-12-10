import {addReading} from './readings.mjs';
import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { bounded, id } from './state.mjs';
import { validateTime } from './scheduler.mjs';
import { attachLab } from './lab.mjs';
const web=join(dirname(fileURLToPath(import.meta.url)),'../web');
const same=(a,b)=>{if(typeof a!=='string')return false;const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);};
async function body(req,max=200000){const parts=[];let n=0;for await(const part of req){n+=part.length;if(n>max)throw new Error('Arquivo muito grande.');parts.push(part);}return Buffer.concat(parts);}
export function buildPanel(config,app){
  const session=randomBytes(24).toString('hex'),csrf=randomBytes(24).toString('hex'),pair=randomBytes(24).toString('hex');
  const send=(res,status,value,type='application/json',headers={})=>{const bytes=Buffer.isBuffer(value)?value:Buffer.from(type==='application/json'?JSON.stringify(value):value);res.writeHead(status,{'Content-Type':type,'Content-Length':bytes.length,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'self'; img-src 'self' blob:; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'",...headers});res.end(bytes);};
  const authorized=req=>(req.headers.cookie||'').split(';').some(x=>x.trim()===`aia_panel=${session}`);
  const panel=createServer(async(req,res)=>{
    const host=req.headers.host||'';if(!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host))return send(res,403,{error:'Use localhost.'});
    const route=new URL(req.url,'http://localhost').pathname,origin=req.headers.origin;
    // Extension bridge has a separate, revocable capability; it cannot access profile or API credentials.
    if(route.startsWith('/music/')){
      if(config.simulation)return send(res,403,{error:'Player externo desligado na simulação.'});
      if(origin&&!/^chrome-extension:\/\/[a-p]{32}$/.test(origin))return send(res,403,{error:'Origem inválida.'});
      if(req.method==='OPTIONS')return send(res,204,'','text/plain',{'Access-Control-Allow-Origin':origin||'null','Access-Control-Allow-Headers':'X-AIA-Pair, Content-Type','Access-Control-Allow-Methods':'GET, POST'});
      const headers=origin?{'Access-Control-Allow-Origin':origin}:{};
      if(!same(req.headers['x-aia-pair'],pair))return send(res,401,{error:'Pareamento necessário.'},'application/json',headers);
      try{if(route==='/music/poll'&&req.method==='GET')return send(res,200,{commands:app.integrations.musicPoll()},'application/json',headers);
        if(route==='/music/ack'&&req.method==='POST'){const input=JSON.parse((await body(req,4096)).toString());return send(res,200,{ok:app.integrations.musicAck(input.id,input)},'application/json',headers);}
      }catch{return send(res,400,{error:'Resposta inválida.'},'application/json',headers);}return send(res,404,{error:'Rota não encontrada.'},'application/json',headers);
    }
    if(origin&&origin!==`http://${host}`)return send(res,403,{error:'Origem inválida.'});
    const staticFiles={'/':'index.html','/app.js':'app.js','/style.css':'style.css','/laboratorio':'lab.html','/lab.js':'lab.js','/lab.css':'lab.css','/lab-worklet.js':'lab-worklet.js','/lab-audio.mjs':'lab-audio.mjs','/aia3d/animation.mjs':'../assets/aia3d/animation.mjs'};
    const pose=route.match(/^\/aia3d\/poses\/([0-8]-[a-z-]+\.png)$/);
    if(pose&&req.method==='GET'&&authorized(req)){try{return send(res,200,readFileSync(join(web,'../assets/aia3d/poses',pose[1])),'image/png');}catch{return send(res,404,{error:'Pose não encontrada.'});}}
    if(req.method==='GET'&&staticFiles[route]){const name=staticFiles[route],type=/\.(js|mjs)$/.test(name)?'text/javascript':name.endsWith('.css')?'text/css':'text/html';return send(res,200,readFileSync(join(web,name)),type+'; charset=utf-8',{'Set-Cookie':`aia_panel=${session}; HttpOnly; SameSite=Strict; Path=/`});}
    if(!authorized(req))return send(res,401,{error:'Abra o painel novamente.'});
    if(req.method==='POST'&&!same(req.headers['x-aia-csrf'],csrf))return send(res,403,{error:'Atualize a página.'});
    try{
      const c=app.companion,store=c.store;
      if(route==='/api/state'&&req.method==='GET')return send(res,200,{csrf,simulation:config.simulation===true,state:store.snapshot(),activeId:c.activeId,screen:app.display.screen,screenAck:app.display.ack,connections:app.integrations.status(),configuration:app.integrations.publicSettings(),device:app.device(),metrics:app.metrics,busy:app.busy(),labActive:app.labActive?.()||false,sources:app.integrations.lastSources});
      if(route==='/api/frame'&&req.method==='GET')return send(res,200,app.display.frame||Buffer.alloc(0),'application/octet-stream');
      if(req.method!=='POST')return send(res,404,{error:'Rota não encontrada.'});
      if(config.simulation&&['/api/lab/session','/api/integration','/api/pair'].includes(route))return send(res,403,{error:'Microfone, contas e aparelhos externos ficam desligados nesta simulação.'});
      if(route==='/api/lab/session')return send(res,200,{ticket:lab.ticket()});
      if(app.labActive?.()||app.deviceConversationActive?.())return send(res,409,{error:'Encerre a conversa por voz antes de alterar o painel.'});
      if(route==='/api/image'){const title=new URL(req.url,'http://localhost').searchParams.get('title');return send(res,200,{ok:true,image:app.display.add(title,await body(req,115200))});}
      if(req.headers['content-type']!=='application/json')throw new Error('Use JSON.');const input=JSON.parse((await body(req)).toString());
      if(route==='/api/text')return send(res,200,{ok:true,text:await app.text(bounded(input.text,2000))});
      if(route==='/api/pair')return send(res,200,{ok:true,pair});
      if(route==='/api/printer-watch'){if(!['watch','unwatch'].includes(input.action))throw Error('Ação inválida.');return send(res,200,await app.integrations.perform({service:'printer',action:input.action,profileId:c.requireProfile().id}));}
      if(route==='/api/integration')return send(res,200,app.integrations.configure(input.service,input));
      if(route==='/api/profile'){
        if(input.action==='select'){if(!store.snapshot().profiles.some(p=>p.id===input.id))throw new Error('Perfil não encontrado.');c.setActive(input.id);return send(res,200,{ok:true});}
        if(input.action==='leave'){c.setActive(null);return send(res,200,{ok:true});}
        if(input.action==='policy'){if(!['adult','child','unspecified'].includes(input.role))throw new Error('Tipo de perfil inválido.');validateTime(input.quietStart);validateTime(input.quietEnd);store.update(s=>{const p=s.profiles.find(p=>p.id===input.id);if(!p)throw new Error('Perfil não encontrado.');p.role=input.role;p.policy={ageBand:input.ageBand?bounded(input.ageBand,40):null,quietStart:input.quietStart,quietEnd:input.quietEnd,guardianConfigured:input.guardianConfigured===true};});return send(res,200,{ok:true});}
      }
      if(route==='/api/settings'){validateTime(input.quietStart);validateTime(input.quietEnd);store.update(s=>{s.settings.quietStart=input.quietStart;s.settings.quietEnd=input.quietEnd;s.settings.autoReadOnSilence=false;if(!Number.isInteger(input.maxVoiceTurns)||input.maxVoiceTurns<1||input.maxVoiceTurns>12)throw new Error('Use 1 a 12 turnos.');s.settings.maxVoiceTurns=input.maxVoiceTurns;});return send(res,200,{ok:true});}
      if(route==='/api/reading'){addReading(store,input);return send(res,200,{ok:true});}
      if(route==='/api/legacy-notes'){const p=c.requireProfile();for(const note of app.tools.notes){const r=c.organize({action:'add',kind:'note',text:note.text,id:null,due_at:null});if(!r.ok)throw new Error('Não foi possível importar todas as notas.');}return send(res,200,{ok:true,profile:p.name,count:app.tools.notes.length,originalPreserved:true});}
      if(route==='/api/image/remove'){app.display.remove(input.id);return send(res,200,{ok:true});}
      return send(res,404,{error:'Rota não encontrada.'});
    }catch(e){return send(res,400,{error:e.message||'Não foi possível concluir.'});}
  });
  const lab=attachLab(panel,config,app,authorized);
  panel.stopLab=()=>lab.close();
  return panel;
}

