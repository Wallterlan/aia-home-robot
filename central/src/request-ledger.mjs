import {readFileSync,mkdirSync,openSync,writeFileSync,fsyncSync,closeSync,renameSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {SessionError} from './session-coordinator.mjs';
const validId=id=>typeof id==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id);

export function validateLedger(s,maximum=4096){
  if(s.schema!==1||!Array.isArray(s.rows)||!Number.isFinite(s.lastNow)||s.lastNow<0||s.rows.length>maximum||new Set(s.rows.map(r=>r?.id)).size!==s.rows.length||s.rows.some(r=>!r||!validId(r.id)||!Number.isSafeInteger(r.createdAt)||!Number.isFinite(r.recordedAt)||r.recordedAt>s.lastNow||!['pending','completed','uncertain'].includes(r.state)||typeof r.digest!=='string'||!/^\w{64}$/.test(r.digest)||!/^[a-f0-9]+$/.test(r.digest)))throw Error('Invalid ledger; file preserved');
  return s;
}

// Persist intent BEFORE any tool/answer can run. On ambiguity/restart do not
// replay. Only IDs/digests/timestamps/status are kept, never text/audio/tokens.
export class RequestLedger {
  constructor(dir,{clock=()=>Date.now(),maximum=4096}={}){
    mkdirSync(dir,{recursive:true,mode:0o700});this.file=join(dir,'aia-request-ledger.json');this.clock=clock;this.maximum=maximum;this.lastNow=0;
    try{const s=JSON.parse(readFileSync(this.file));
      validateLedger(s,maximum);
      this.rows=s.rows;this.lastNow=s.lastNow;}
    catch(e){if(e.code!=='ENOENT')throw e;this.rows=[];}
  }
  save(){const temp=this.file+'.'+randomUUID()+'.tmp',fd=openSync(temp,'wx',0o600);try{writeFileSync(fd,JSON.stringify({schema:1,lastNow:this.lastNow,rows:this.rows}));fsyncSync(fd);}finally{closeSync(fd);}renameSync(temp,this.file);}
  reserve(id,createdAt,path,body){
    const now=this.clock();if(!Number.isFinite(now)||now<this.lastNow)throw new SessionError('clock_unavailable',503);
    if(!validId(id)||!Number.isSafeInteger(createdAt)||createdAt>now+5000||now-createdAt>60000)throw new SessionError('stale_request',400);
    const digest=createHash('sha256').update(path+'\n').update(body).digest('hex');
    const prior=this.rows.find(x=>x.id===id);if(prior)throw new SessionError(prior.digest===digest&&prior.createdAt===createdAt?'request_already_seen':'request_id_conflict');
    // An old packet can no longer meet admission freshness before its record
    // is pruned. Never change timestamps/IDs when retrying a client request.
    this.rows=this.rows.filter(x=>now-x.recordedAt<=120000);
    if(this.rows.length>=this.maximum)throw new SessionError('ledger_capacity',503);
    this.lastNow=now;this.rows.push({id,createdAt,recordedAt:now,digest,state:'pending'});this.save();
  }
  finish(id,ok){const row=this.rows.find(x=>x.id===id);if(row){row.state=ok?'completed':'uncertain';this.save();}}
}
