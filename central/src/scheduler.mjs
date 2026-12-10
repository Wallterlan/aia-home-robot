import { id, bounded } from './state.mjs';

export function localTime(date, timezone) {
  const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23',weekday:'short'}).formatToParts(date).map(x=>[x.type,x.value]));
  return { date:`${p.year}-${p.month}-${p.day}`, time:`${p.hour}:${p.minute}`, day:['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].indexOf(p.weekday) };
}
export function quietNow(settings, date, timezone) {
  const {quietStart:a,quietEnd:b}=settings;
  if(!a||!b||a===b)return false;
  const t=localTime(date,timezone).time;
  return a<b?t>=a&&t<b:t>=a||t<b;
}
export function validateTime(value) { if(typeof value!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(value))throw new Error('Use horário de 00:00 a 23:59.');return value; }
const allowance=job=>job.kind==='printer'?24*60*60_000:5*60_000;
export class Scheduler {
  constructor(store, timezone, clock=()=>new Date()) { this.store=store;this.timezone=timezone;this.clock=clock; }
  timer(profileId,label,seconds) {
    if(!Number.isInteger(seconds)||seconds<1||seconds>86400)throw new Error('Use um intervalo de 1 segundo a 24 horas.');
    const job={id:id(),profileId,label:bounded(label,100),kind:'timer',dueAt:new Date(+this.clock()+seconds*1000).toISOString(),state:'pending',createdAt:this.clock().toISOString()};
    return this.store.update(s=>{if(s.jobs.filter(j=>j.state==='pending').length>=100)throw new Error('Há muitos lembretes ativos.');s.jobs.push(job);return job;});
  }
  tick() {
    const now=this.clock(), local=localTime(now,this.timezone), snapshot=this.store.snapshot();
    const routines=snapshot.routines.filter(r=>{
      if(!r.enabled||!r.days.includes(local.day)||r.at>local.time||snapshot.jobs.some(j=>j.occurrence===`${r.id}:${local.date}`))return false;
      const since=r.activeSince||r.createdAt;
      if(since){const started=localTime(new Date(since),this.timezone);if(started.date>local.date||(started.date===local.date&&started.time>r.at))return false;}
      return true;
    });
    const due=snapshot.jobs.some(j=>{if(j.state!=='pending'||Date.parse(j.dueAt)>+now)return false;if(j.kind!=='printer'||+now-Date.parse(j.dueAt)>allowance(j))return true;const p=snapshot.profiles.find(p=>p.id===j.profileId);const settings=p?.role==='child'?{quietStart:p.policy?.quietStart||'21:00',quietEnd:p.policy?.quietEnd||'08:00'}:snapshot.settings;return !p||!quietNow(settings,now,this.timezone);});
    const expired=snapshot.deliveries.some(d=>Date.parse(d.expiresAt)<+now&&(d.state==='pending'||(['claimed','played'].includes(d.state)&&snapshot.jobs.find(j=>j.id===d.jobId)?.state==='awaiting')));
    if(!routines.length&&!due&&!expired)return;
    this.store.update(s=>{
      for(const d of s.deliveries.filter(d=>Date.parse(d.expiresAt)<+now)){const j=s.jobs.find(j=>j.id===d.jobId);if(d.state==='pending'){d.state='expired';if(j?.state==='ready')j.state='missed';}else if(['claimed','played'].includes(d.state)&&j?.state==='awaiting')j.state='no_response';}
      for(const r of routines) {
        const occurrence=`${r.id}:${local.date}`;
        if(s.jobs.some(j=>j.occurrence===occurrence))continue;
        const missed=r.at<local.time;
        s.jobs.push({id:id(),profileId:r.profileId,label:r.label,kind:r.kind,...r.readingId?{readingId:r.readingId}:{},dueAt:now.toISOString(),state:missed?'missed':'pending',routineId:r.id,occurrence,createdAt:now.toISOString(),scheduledLocal:{date:local.date,at:r.at,timezone:this.timezone},...(missed?{reason:'service_unavailable_at_routine_time'}:{})});
      }
      for(const job of s.jobs.filter(j=>j.state==='pending'&&Date.parse(j.dueAt)<=+now)) {
        const owner=s.profiles.find(p=>p.id===job.profileId);
        if(!owner){job.state='cancelled';continue;}
        const settings=owner.role==='child'?{quietStart:owner.policy?.quietStart||'21:00',quietEnd:owner.policy?.quietEnd||'08:00'}:s.settings;
        if(+now-Date.parse(job.dueAt)>allowance(job)){job.state='missed';job.reason='service_unavailable_or_late';continue;}
        if(quietNow(settings,now,this.timezone)){if(job.kind!=='printer'){job.state='quiet';job.reason='quiet_hours';}continue;}
        job.state='ready';
        s.deliveries.push({id:id(),jobId:job.id,profileId:job.profileId,createdAt:now.toISOString(),expiresAt:new Date(job.kind==='printer'?Date.parse(job.dueAt)+allowance(job):+now+5*60_000).toISOString(),state:'pending'});
      }
      // Retain bounded history without deleting live work.
      if(s.jobs.length>800)s.jobs=s.jobs.filter(j=>['pending','ready','awaiting'].includes(j.state)).concat(s.jobs.filter(j=>!['pending','ready','awaiting'].includes(j.state)).slice(-500));
      const retainedJobs=new Set(s.jobs.map(j=>j.id));s.deliveries=s.deliveries.filter(d=>retainedJobs.has(d.jobId));
      if(s.deliveries.length>800)s.deliveries=s.deliveries.filter(d=>['pending','claimed'].includes(d.state)).concat(s.deliveries.filter(d=>!['pending','claimed'].includes(d.state)).slice(-500));
    });
  }
  claim(profileId) {
    const now=this.clock(), state=this.store.snapshot();
    const found=state.deliveries.find(d=>d.profileId===profileId&&d.state==='pending');
    if(!found)return null;
    const pendingJob=state.jobs.find(j=>j.id===found.jobId),pendingOwner=state.profiles.find(p=>p.id===profileId);
    const pendingSettings=pendingOwner?.role==='child'?{quietStart:pendingOwner.policy?.quietStart||'21:00',quietEnd:pendingOwner.policy?.quietEnd||'08:00'}:state.settings;
    if(pendingJob?.kind==='printer'&&pendingOwner&&Date.parse(found.expiresAt)>=+now&&quietNow(pendingSettings,now,this.timezone))return null;
    return this.store.update(s=>{
      const d=s.deliveries.find(d=>d.id===found.id),job=s.jobs.find(j=>j.id===d.jobId);
      if(!job||job.state!=='ready'){d.state='cancelled';return null;}
      if(Date.parse(d.expiresAt)<+now){d.state='expired';if(job)job.state='missed';return null;}
      const owner=s.profiles.find(p=>p.id===profileId),settings=owner?.role==='child'?{quietStart:owner.policy?.quietStart||'21:00',quietEnd:owner.policy?.quietEnd||'08:00'}:s.settings;
      if(!owner||quietNow(settings,now,this.timezone)){d.state='cancelled';job.state=owner?'quiet':'cancelled';job.reason=owner?'quiet_hours':'profile_missing';return null;}
      // At most once: a lost response is uncertain, never automatically replayed.
      d.state='claimed';d.claimedAt=now.toISOString();if(job)job.state='awaiting';
      return {id:d.id,job:structuredClone(job)};
    });
  }
  acknowledge(deliveryId, success) {
    return this.store.update(s=>{const d=s.deliveries.find(x=>x.id===deliveryId);if(!d||d.state!=='claimed')throw new Error('Aviso não está aguardando confirmação.');d.state=success?'played':'failed';if(success){const j=s.jobs.find(j=>j.id===d.jobId);if(j?.kind==='printer'&&j.state==='awaiting')j.state='done';}if(!success){const j=s.jobs.find(j=>j.id===d.jobId);if(j?.state==='awaiting'){j.state='failed';j.reason='playback_failed';}}d.completedAt=this.clock().toISOString();return {ok:true};});
  }
  settle(profileId,jobId,action,minutes=10) {
    return this.store.update(s=>{
      const job=s.jobs.find(j=>j.id===jobId&&j.profileId===profileId);if(!job)throw new Error('Lembrete não encontrado neste perfil.');
      if(!['done','skip','snooze','cancel'].includes(action))throw new Error('Ação desconhecida.');
      if(action==='snooze') {if(!Number.isInteger(minutes)||minutes<1||minutes>1440)throw new Error('Adiamento de 1 a 1440 minutos.');job.state='pending';job.dueAt=new Date(+this.clock()+minutes*60_000).toISOString();}
      else job.state={done:'done',skip:'skipped',cancel:'cancelled'}[action];
      for(const d of s.deliveries.filter(d=>d.jobId===job.id&&['pending','claimed','played'].includes(d.state))){d.previousState=d.state;d.state='settled';d.resolution=action;}
      return job;
    });
  }
}
