import {randomUUID} from 'node:crypto';
const running = new Set(['printing','starting','finishing','paused','pausing','resuming']);
export function printerObservation(data) {
  if (!data || typeof data.state !== 'string') throw Error('Estado da impressora inválido.');
  const file=data.job?.file, completion=data.progress?.completion;
  return {phase:data.state.toLowerCase().trim(), file:typeof file?.name==='string'?file.name.slice(0,160):'',
    key:file?.name?JSON.stringify([file.origin||'',file.path||file.name,file.date??null]):null,
    completion:Number.isFinite(completion)&&completion>=0&&completion<=100?completion:null};
}
// Durable observation + notice in one transaction; no print-control commands.
export function observePrinter(store, cfg, data, now) {
  return store.update(s=>observePrinterState(s,cfg,data,now));
}
export function observePrinterState(s,cfg,data,now) {
  const obs=printerObservation(data),stamp=new Date(now).toISOString();
    if(!s.profiles.some(p=>p.id===cfg.watch.profileId))return {ignored:'profile_missing'};
    let p=s.printerWatch;
    if(!p || p.source!==(cfg.url||'relay:printer') || p.profileId!==cfg.watch.profileId)p={source:cfg.url||'relay:printer',profileId:cfg.watch.profileId,runId:null,key:null,phase:'unknown',file:'',completion:null,updatedAt:stamp};
    const active=running.has(obs.phase)&&!!obs.key;
    if(active&&(!p.runId||p.key!==obs.key))p={...p,runId:randomUUID(),key:obs.key,file:obs.file,notified:false};
    let event=null;
    if(p.runId&&!p.notified){
      if(obs.phase==='error'||obs.phase.startsWith('error:'))event='error';
      else if(obs.phase==='cancelled')event='cancelled';
      else if(obs.phase==='operational'&&obs.key===p.key&&obs.completion===100)event='completed';
    }
    if(event){
      const canQueue=s.jobs.filter(j=>['pending','ready','awaiting'].includes(j.state)).length<100;
      const label=event==='completed'?`A impressora informou que terminou ${p.file}.`:event==='error'?`A impressora informou um erro durante ${p.file}. Confira a impressora.`:`A impressão de ${p.file} foi cancelada.`;
      if(canQueue)s.jobs.push({id:randomUUID(),profileId:cfg.watch.profileId,label,kind:'printer',dueAt:stamp,createdAt:stamp,state:'pending',occurrence:`printer:${p.runId}:${event}`});
      const history={profileId:cfg.watch.profileId,occurrence:`printer:${p.runId}:${event}`,event,file:p.file,observedAt:stamp,notificationQueued:canQueue};
      s.printerHistory=[...(s.printerHistory||[]),history].slice(-50);
      p.notified=true;p.runId=null;
    } else if(!active&&obs.phase==='operational')p.runId=null; // end without proof: never invent success
    s.printerWatch={...p,...obs,updatedAt:stamp};
    return {event,phase:obs.phase};
}
// All sessions sharing a store share one poll and cooldown.
const polls=new WeakMap();
export async function pollPrinter(integrations, signal) {
  const cfg=integrations.reload().printer,store=integrations.store,now=integrations.clock();
  if(!cfg?.enabled||!cfg.watch?.enabled||!store.snapshot().profiles.some(p=>p.id===cfg.watch.profileId))return {disabled:true};
  let state=polls.get(store);if(!state){state={next:0,pending:null};polls.set(store,state);}
  if(state.pending)return state.pending;if(now<state.next)return {cooldown:true};state.next=now+15000;
  const signature=JSON.stringify(cfg);
  state.pending=(async()=>{
    try{
      const d=await integrations.readPrinter(cfg,signal);
      signal?.throwIfAborted();
      if(signature!==JSON.stringify(integrations.reload().printer))return {ignored:'configuration_changed'};
      return observePrinter(store,cfg,d,now);
    }catch(e){if(signal?.aborted)return {aborted:true};return {unavailable:true};}
  })();try{return await state.pending;}finally{state.pending=null;}
}
