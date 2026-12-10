import {MAX_OUTPUT_BYTES} from './audio.mjs';
import {prepareSpeakerPCM} from './playback.mjs';
import {printerNoticeText} from './printer-notice.mjs';
import {quietNow} from './scheduler.mjs';

// One background generation globally. Retained PCM plus the active generation's
// worst-case reservation never exceeds this cap. Temporary limiter buffers are
// separate, bounded by prepareSpeakerPCM's existing MAX_OUTPUT_BYTES check.
export const NOTICE_CACHE_BYTES=4*MAX_OUTPUT_BYTES;
export const NOTICE_CACHE_PROFILES=12;
export const NOTICE_PREPARE_MS=45000;

export class PreparedHeadNotices {
  constructor({companion,config,speak}) {
    this.companion=companion;this.config=config;this.speak=speak;
    this.slots=new Map();this.failures=new Set();this.active=null;
    this.bytes=0;this.closed=false;
  }
  state() {return {preparing:!!this.active,cachedProfiles:this.slots.size,cachedBytes:this.bytes,reservedBytes:this.active&&!this.active.pcm?MAX_OUTPUT_BYTES:0,maxBytes:NOTICE_CACHE_BYTES};}
  capabilities() {
    const state=this.companion.store.snapshot(),now=Date.now();
    const awaiting=new Set(state.jobs.filter(j=>j.state==='awaiting').map(j=>j.id));
    // Include delivered-but-unacknowledged claims, and shared Pi claims. A
    // consumed PCM cache is not proof that the person heard the notification.
    const outstanding=state.deliveries.filter(d=>d.state==='claimed'&&awaiting.has(d.jobId)&&Date.parse(d.expiresAt)>now).length;
    return {noticePreparing:!!this.active,noticeReady:[...this.slots.values()].filter(s=>!!s.pcm).length,noticeOutstanding:outstanding};
  }
  current(slot) {
    const state=this.companion.store.snapshot();
    const delivery=state.deliveries.find(d=>d.id===slot.event.id);
    const job=state.jobs.find(j=>j.id===slot.event.job.id);
    const owner=state.profiles.find(p=>p.id===slot.profileId);
    const valid=delivery?.state==='claimed'&&job?.state==='awaiting'&&
      delivery.profileId===slot.profileId&&job.profileId===slot.profileId&&!!owner;
    return {state,delivery,job,owner,valid,expired:!delivery||Date.parse(delivery.expiresAt)<=Date.now()};
  }
  remove(slot) {
    if(this.slots.get(slot.profileId)!==slot)return;
    this.slots.delete(slot.profileId);
    if(slot.pcm){this.bytes-=slot.pcm.length;slot.pcm=null;}
  }
  fail(slot,report=true) {
    const owned=this.slots.get(slot.profileId)===slot;
    if(!owned)return;
    const current=this.current(slot);
    this.remove(slot);
    // Never overwrite a user's settle/cancel, a printer-watch cancellation,
    // expiry or another runtime's later state. No failed claim is requeued.
    if(current.valid&&!current.expired)this.companion.scheduler.acknowledge(slot.event.id,false);
    if(report&&!this.closed)this.failures.add(slot.profileId);
  }
  sweep() {
    const state=this.companion.store.snapshot();
    for(const profileId of this.failures)if(!state.profiles.some(p=>p.id===profileId))this.failures.delete(profileId);
    for(const slot of this.slots.values()) {
      const current=this.current(slot);
      if(!current.valid||current.expired) {
        this.remove(slot);slot.control.abort('notice_no_longer_deliverable');
      }
    }
  }
  permitted(current) {
    const settings=current.owner.role==='child'
      ?{quietStart:current.owner.policy?.quietStart||'21:00',quietEnd:current.owner.policy?.quietEnd||'08:00'}
      :current.state.settings;
    return !quietNow(settings,new Date(),this.config.timezone);
  }
  poll(profileId) {
    if(this.closed)return null;
    this.sweep();
    if(this.failures.delete(profileId))return {failed:true};
    const cached=this.slots.get(profileId);
    if(cached) {
      const current=this.current(cached);
      if(!cached.pcm||!current.valid||current.expired||!this.permitted(current))return null;
      // Consume before any write. A lost 200/ACK is uncertain, never replayed.
      const result={event:cached.event,pcm:cached.pcm};this.remove(cached);return result;
    }
    if(this.active||this.slots.size>=NOTICE_CACHE_PROFILES||this.bytes+MAX_OUTPUT_BYTES>NOTICE_CACHE_BYTES)return null;
    const owner=this.companion.profile();if(!owner||owner.id!==profileId)return null;
    const event=this.companion.scheduler.claim(profileId);if(!event)return null;
    const slot={profileId,event,control:new AbortController(),pcm:null};
    this.slots.set(profileId,slot);this.active=slot;
    const text=event.job.kind==='printer'?`${owner.name}, ${printerNoticeText(event.job,this.config.timezone)}`
      :event.job.kind==='reading'?`${owner.name}, chegou o horário de ${event.job.label}. Você já fez sua leitura?`
      :`${owner.name}, ${event.job.label}. Diga feito, pular ou adiar dez minutos.`;
    const timer=setTimeout(()=>slot.control.abort('notice_prepare_timeout'),NOTICE_PREPARE_MS);timer.unref?.();
    // No await in the request handler: this GET returns 204 even if TTS is slow.
    // Keep the active slot until the provider settles, including after abort;
    // an uncooperative provider cannot start a second generation in parallel.
    slot.work=Promise.resolve().then(()=>{
      slot.control.signal.throwIfAborted();return this.speak(text,this.config,slot.control.signal);
    }).then(pcm=>{
      slot.control.signal.throwIfAborted();this.sweep();
      if(this.closed||this.slots.get(profileId)!==slot)return;
      const prepared=prepareSpeakerPCM(pcm);
      if(this.bytes+prepared.length>NOTICE_CACHE_BYTES)throw Error('Notice cache limit');
      slot.pcm=prepared;this.bytes+=prepared.length;
    }).catch(()=>{
      // StateStore errors must fail closed, not become an unhandled rejection.
      try{this.fail(slot);}catch{this.remove(slot);if(!this.closed)this.failures.add(profileId);}
    }).finally(()=>{clearTimeout(timer);if(this.active===slot)this.active=null;});
    return null;
  }
  close() {
    if(this.closed)return;
    this.closed=true;this.failures.clear();
    for(const slot of [...this.slots.values()]) {
      slot.control.abort('server_shutdown');
      try{this.fail(slot,false);}catch{this.remove(slot);}
    }
  }
}
