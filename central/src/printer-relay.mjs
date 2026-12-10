import {timingSafeEqual} from 'node:crypto';
import {printerObservation,observePrinterState} from './printer-watch.mjs';
// Push-only telemetry. There is no command, arbitrary URL or actuator route.
export class PrinterRelay {
  constructor(store,{token,clock=Date.now,watchConfig=()=>null}={}){if(typeof token!=='string'||token.length<24)throw Error('printer_relay_credential_required');Object.assign(this,{store,token,clock,watchConfig});this.latest=null;}
  authorized(value){const a=Buffer.from(value||''),b=Buffer.from('Bearer '+this.token);return a.length===b.length&&timingSafeEqual(a,b);}
  accept(input){
    const now=this.clock();
    if(!Number.isSafeInteger(now)||!input||typeof input.boot!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(input.boot)||!Number.isSafeInteger(input.sequence)||input.sequence<1||!Number.isSafeInteger(input.observedAt)||input.observedAt>now+5000||now-input.observedAt>30000)throw Error('printer_report_invalid_or_stale');
    const old=this.store.snapshot().printerRelay;
    if(old&&(now<old.receivedAt||input.observedAt<old.observedAt||(input.boot===old.boot?input.sequence<=old.sequence:input.observedAt<=old.observedAt||old.retired.includes(input.boot))))throw Error('printer_report_out_of_order');
    const available=input.available===true;let data=null;
    if(available){const o=printerObservation(input.data);if(o.phase.length>100||o.key?.length>1000)throw Error('printer_report_invalid');data={state:input.data.state,job:{file:input.data.job?.file?{name:o.file,origin:input.data.job.file.origin||'',path:input.data.job.file.path||o.file,date:input.data.job.file.date??null}:null},source:input.data.source==='Bambu Lab A1 mini'?'Bambu Lab A1 mini':'OctoPrint',progress:{completion:o.completion,remainingSeconds:Number.isFinite(input.data.progress?.remainingSeconds)&&input.data.progress.remainingSeconds>=0&&input.data.progress.remainingSeconds<=2592000?input.data.progress.remainingSeconds:null}};}
    const retired=old?.retired||[];if(old&&old.boot!==input.boot)retired.push(old.boot);
    // Checkpoint metadata only: repeated reports cannot recreate a completed notice after restart.
    const cfg=this.watchConfig();
    this.store.update(s=>{s.printerRelay={boot:input.boot,sequence:input.sequence,observedAt:input.observedAt,receivedAt:now,retired:retired.slice(-16)};
      if(available&&cfg?.enabled&&cfg.source==='relay'&&cfg.watch?.enabled)observePrinterState(s,cfg,data,input.observedAt);
    });
    this.latest={available,data,receivedAt:now,observedAt:input.observedAt};return {ok:true};
  }
  read(){const v=this.latest,now=this.clock();if(!v?.available||now<v.receivedAt||now-v.receivedAt>45000||now-v.observedAt>45000)throw Error('A impressora está sem informação recente da conexão de monitoramento.');return structuredClone(v.data);}
}
