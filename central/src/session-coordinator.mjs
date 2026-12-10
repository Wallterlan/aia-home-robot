import {randomUUID} from 'node:crypto';

export class SessionError extends Error {
  constructor(code,status=409){super(code);this.code=code;this.status=status;}
}
const need=(ok,code,status)=>{if(!ok)throw new SessionError(code,status);};
const phases=new Set(['idle','listening','hearing','thinking','speaking','paused']);

// Thresholds are provisional, configurable signal levels, never metres.
export class ProximityGate {
  constructor({near=-55,far=-70,nearMs=3000,farMs=5000,gapMs=2000,lostMs=8000}={}){
    need(near>far&&near<=0&&far>=-127&&nearMs>0&&farMs>0&&gapMs>0&&lostMs>=gapMs,'invalid_proximity_config',400);
    Object.assign(this,{near,far,nearMs,farMs,gapMs,lostMs});this.reset();
  }
  reset(){this.state='unknown';this.average=null;this.last=-Infinity;this.seq=0;this.since=null;this.candidate=null;}
  sample(rssi,sequence,now){
    if(!Number.isFinite(rssi)||rssi>0||rssi< -127||!Number.isSafeInteger(sequence)||sequence<=this.seq||now<this.last)return this.state;
    if(now-this.last>this.gapMs){this.since=null;this.candidate=null;this.average=null;}
    this.seq=sequence;this.last=now;this.average=this.average===null?rssi:this.average*.65+rssi*.35;
    const next=this.average>=this.near?'near':this.average<=this.far?'far':null;
    if(!next){this.since=null;this.candidate=null;return this.state;}
    if(next!==this.candidate){this.candidate=next;this.since=now;}
    if(now-this.since>=(next==='near'?this.nearMs:this.farMs))this.state=next;
    return this.state;
  }
  tick(now){if(now-this.last>=this.lostMs){this.state='far';this.since=null;this.candidate=null;this.average=null;}return this.state;}
}

// One owner per logical conversation. Transfer requires an explicit source
// playback/capture stop ACK, then a destination ACK. This is not a BLE scanner.
export class SessionCoordinator {
  constructor({ids=['head','pi'],clock=()=>performance.now(),leaseMs=6000,offerMs=8000,recoveryGraceMs=250,
    ready=()=>true,replaceable=()=>true,onFence=()=>{},proximity={}}={}){
    need(ids.length===2&&new Set(ids).size===2&&ids.every(x=>/^[a-z][a-z0-9_-]{0,31}$/.test(x)),'invalid_devices',400);
    need(leaseMs>=1000&&leaseMs<=30000&&offerMs>=1000&&recoveryGraceMs>=200,'invalid_timing',400);
    Object.assign(this,{ids,clock,leaseMs,offerMs,recoveryGraceMs,ready,replaceable,onFence});
    this.boot=randomUUID();this.lastNow=0;this.devices=new Map();this.sessions=new Map();this.offers=new Map();this.gate=new ProximityGate(proximity);
    for(const id of ids){const session={id:randomUUID(),home:id,owner:id,generation:1,leaseUntil:0,lastOwner:id,expiredAt:null};this.sessions.set(session.id,session);this.devices.set(id,{id,home:session.id,session:session.id,connection:null,seq:0,seen:-Infinity,ready:false,phase:'paused'});}
  }
  now(){const value=this.clock();need(Number.isFinite(value)&&value>=this.lastNow,'monotonic_clock_invalid',503);this.lastNow=value;return value;}
  device(id){const d=this.devices.get(id);need(d,'unknown_device',401);return d;}
  online(d,now=this.now()){return !!d.connection&&d.ready&&now-d.seen<this.leaseMs;}
  fence(s){this.onFence(s.id);s.generation++;}
  hello(id){
    const d=this.device(id),s=this.sessions.get(d.session);d.connection=randomUUID();d.seq=0;d.seen=this.now();d.ready=false;d.phase='paused';
    if(s.owner===id){this.fence(s);s.leaseUntil=0;s.expiredAt=d.seen;}
    if(id===this.ids[1])this.gate.reset();
    return this.view(id);
  }
  connection(id,connection){const d=this.device(id);need(d.connection&&d.connection===connection,'stale_connection');return d;}
  heartbeat(id,{connection,sequence,ready,phase}){
    const d=this.connection(id,connection);need(Number.isSafeInteger(sequence)&&sequence>d.seq,'stale_heartbeat');need(typeof ready==='boolean'&&phases.has(phase),'invalid_heartbeat',400);
    this.tick();d.seq=sequence;d.ready=ready;d.phase=phase;d.seen=this.now();
    const s=this.sessions.get(d.session);
    if(s.owner===id&&ready)s.leaseUntil=d.seen+this.leaseMs;
    else if(s.owner===null&&s.lastOwner===id&&!this.offers.size&&ready){this.fence(s);s.owner=id;s.expiredAt=null;s.leaseUntil=d.seen+this.leaseMs;}
    return this.view(id);
  }
  active(id,connection,generation){
    this.tick();const d=this.connection(id,connection),s=this.sessions.get(d.session);
    need(this.online(d)&&s.owner===id&&s.leaseUntil>this.now()&&s.generation===generation,'inactive_session');return s;
  }
  view(id){
    const d=this.device(id),s=this.sessions.get(d.session),now=this.now();
    const offer=[...this.offers.values()].find(x=>x.source===id||x.target===id);
    return {device:id,boot:this.boot,connection:d.connection,session:s.id,generation:s.generation,
      mode:s.owner===id&&this.online(d,now)&&s.leaseUntil>now?'active':'standby',
      leaseMs:s.owner===id&&this.online(d,now)?Math.max(0,s.leaseUntil-now):0,
      offer:offer?{id:offer.id,source:offer.source,target:offer.target,stage:offer.stage,remainingMs:Math.max(0,offer.until-now)}:null};
  }
  canReceive(target,session){
    const d=this.device(target),own=this.sessions.get(d.session);
    return this.online(d)&&['idle','paused','listening'].includes(d.phase)&&this.ready(own.id)&&
      (own.id===session.id||this.replaceable(own.id));
  }
  offer(source,target){
    this.tick();need(source!==target,'same_device');need(this.offers.size===0,'transfer_busy');
    const d=this.device(source),s=this.sessions.get(d.session);
    need(s.owner===source&&this.online(d)&&s.leaseUntil>this.now(),'source_unavailable');
    need(['idle','listening'].includes(d.phase)&&this.ready(s.id),'wait_for_boundary');
    need(this.canReceive(target,s),'target_busy');
    const offer={id:randomUUID(),source,target,session:s.id,generation:s.generation,stage:'offered',until:this.now()+this.offerMs};
    this.offers.set(offer.id,offer);return structuredClone(offer);
  }
  release(id,{connection,generation,offerId,stopped}){
    const s=this.active(id,connection,generation),o=this.offers.get(offerId);
    need(o&&o.source===id&&o.session===s.id&&o.stage==='offered','invalid_release');
    need(stopped===true&&this.ready(s.id),'source_not_quiet');
    this.fence(s);s.owner=null;s.lastOwner=id;s.leaseUntil=0;o.stage='released';o.generation=s.generation;
    return this.view(id);
  }
  accept(id,{connection,offerId}){
    this.tick();this.connection(id,connection);const o=this.offers.get(offerId);need(o&&o.target===id&&o.stage==='released','invalid_accept');
    const s=this.sessions.get(o.session);need(s.owner===null&&s.generation===o.generation,'transfer_superseded');need(this.canReceive(id,s),'target_busy');
    this.commit(s,o.source,id);this.offers.delete(o.id);return this.view(id);
  }
  commit(s,source,target){
    const d=this.device(target),previous=this.sessions.get(d.session);
    if(previous.id!==s.id&&previous.owner===target){this.fence(previous);previous.owner=null;previous.leaseUntil=0;}
    d.session=s.id;this.fence(s);s.owner=target;s.lastOwner=target;s.expiredAt=null;s.leaseUntil=this.now()+this.leaseMs;
    // Return the Pi to its pristine home session when the carried conversation
    // returns to the head. Never overwrite or merge an independent conversation.
    const old=this.device(source);
    if(source!==s.home&&old.home!==s.id){old.session=old.home;const home=this.sessions.get(old.home);this.fence(home);home.owner=source;home.lastOwner=source;home.leaseUntil=this.online(old)?this.now()+this.leaseMs:0;}
  }
  observe(id,{connection,rssi,sequence}){
    this.connection(id,connection);need(id===this.ids[1],'observer_not_allowed',403);
    this.gate.sample(rssi,sequence,this.now());return this.consider();
  }
  consider(){
    this.tick();if(this.offers.size)return null;
    const [head,pi]=this.ids,s=this.sessions.get(this.device(head).session),state=this.gate.tick(this.now());
    try{if(state==='near'&&s.owner===head)return this.offer(head,pi);if(state==='far'&&s.owner===pi&&s.home===head)return this.offer(pi,head);}catch(e){if(!(e instanceof SessionError))throw e;}
    return null;
  }
  tick(){
    const now=this.now();
    for(const [id,o]of this.offers)if(now>=o.until){
      const s=this.sessions.get(o.session);this.offers.delete(id);
      if(o.stage==='released'&&s.owner===null){s.lastOwner=o.source;s.expiredAt=now;}
    }
    for(const s of this.sessions.values()){
      if(s.owner&&s.leaseUntil&&now>=s.leaseUntil){this.fence(s);s.lastOwner=s.owner;s.owner=null;s.expiredAt=now;s.leaseUntil=0;for(const [id,o]of this.offers)if(o.session===s.id)this.offers.delete(id);}
      if(s.owner===null&&s.expiredAt!==null&&now-s.expiredAt>=this.recoveryGraceMs&&!this.offers.size){
        const head=this.device(s.home);
        if(s.home===this.ids[0]&&head.session===s.id&&this.canReceive(head.id,s))this.commit(s,s.lastOwner,head.id);
      }
    }
  }
}

export {ClientLease} from './client-lease.mjs';
