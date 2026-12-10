const phases={RUNNING:'printing',PREPARE:'starting',PAUSE:'paused',FINISH:'operational',IDLE:'operational',FAILED:'error'};
const numbers={mc_percent:100,mc_remaining_time:43200,layer_num:100000,total_layer_num:100000};
const temperatures={nozzle_temper:350,bed_temper:150};
const freshMs=30000;
const clean=v=>typeof v==='string'?v.replace(/[\x00-\x1f\x7f]/g,'').slice(0,180):'';
const numeric=(v,max)=>{if(typeof v!=='number'&&typeof v!=='string'||typeof v==='string'&&!v.trim())return null;const n=Number(v);return Number.isFinite(n)&&n>=0&&n<=max?n:null;};
export class BambuStatus {
 constructor({clock=Date.now}={}){this.clock=clock;this.reset();}
 reset(now=null){this.fields={};this.fieldAt={};this.stateAt=null;this.reportAt=null;this.checkedAt=now;this.completeBase=false;}
 checkClock(now){
  if(!Number.isSafeInteger(now)||now<0){this.reset();return false;}
  if(this.checkedAt!==null&&now<this.checkedAt||this.reportAt!==null&&now-this.reportAt>freshMs)this.reset(now);
  this.checkedAt=now;return true;
 }
 accept(input){
  const p=input?.print;if(!p||typeof p!=='object'||Array.isArray(p)||p.command!=='push_status')return false;
  const now=this.clock(),keys=['task_id','subtask_id','subtask_name','gcode_file'];
  if(!this.checkClock(now))return true;
  // Bambu Studio's diff2all contract: msg=0 replaces the complete base and
  // msg=1 contains only changes. Legacy/unknown formats cannot prove that an
  // omitted value is unchanged, so they fall back to individual field expiry.
  if(p.msg===0)this.reset(now);
  else if(p.msg!==1)this.completeBase=false;
  const changed=keys.some(k=>p[k]!==undefined&&this.fields[k]!==undefined&&String(p[k])!==this.fields[k]);
  const next=typeof p.gcode_state==='string'?p.gcode_state.toUpperCase():null;
  const freshRun=next&&['RUNNING','PREPARE'].includes(next)&&['FINISH','FAILED','IDLE'].includes(this.fields.gcode_state);
  if(changed||freshRun)this.reset(now);
  let relevant=false;
  if(p.gcode_state!==undefined){
   // Unknown phases cannot leave an old printing/completed phase alive.
   if(!next||!Object.hasOwn(phases,next)){this.reset(now);return true;}
   if(this.fields.gcode_state!==next)this.completeBase=false;
   this.fields.gcode_state=next;this.stateAt=now;relevant=true;
   if(p.msg===0)this.completeBase=true;
  }
  for(const key of keys)if(typeof p[key]==='string'||typeof p[key]==='number')this.fields[key]=clean(String(p[key]));
  for(const [key,max] of Object.entries(numbers))if(p[key]!==undefined){this.fields[key]=numeric(p[key],max);this.fieldAt[key]=now;if(this.fields[key]!==null)relevant=true;}
  // Bambu sends incremental reports. Live, bounded sensor readings sustain a
  // known phase only while reports remain continuous; they never imply a phase.
  for(const [key,max] of Object.entries(temperatures))if(typeof p[key]==='number'&&Number.isFinite(p[key])&&p[key]>=0&&p[key]<=max)relevant=true;
  if(relevant)this.reportAt=now;
  return true;
 }
 snapshot(){
  const now=this.clock();if(!this.checkClock(now)||this.stateAt===null||this.reportAt===null)return {available:false};
  const p=this.fields;
  // Only a complete base followed by known, continuous deltas proves absent
  // fields unchanged. No local countdown or estimate is synthesized for ETA.
  const number=k=>this.completeBase?p[k]??null:this.fieldAt[k]!=null&&now>=this.fieldAt[k]&&now-this.fieldAt[k]<=freshMs?p[k]??null:null;
  // FINISH explicitly reports completion even if mc_percent was omitted from
  // that delta. The inverse is never inferred: 100 percent alone is not FINISH.
  const completion=p.gcode_state==='IDLE'?null:p.gcode_state==='FINISH'?100:number('mc_percent');
  const name=p.subtask_name||p.gcode_file||'',path=[p.task_id,p.subtask_id,p.gcode_file||name].filter(Boolean).join('|');
  return {available:true,observedAt:this.reportAt,data:{state:phases[p.gcode_state],source:'Bambu Lab A1 mini',job:{file:name?{name,origin:'bambu',path,date:null}:null},progress:{completion,remainingSeconds:['IDLE','FINISH','FAILED'].includes(p.gcode_state)||number('mc_remaining_time')===null?null:number('mc_remaining_time')*60},layers:{current:number('layer_num'),total:number('total_layer_num')}}};
 }
}
