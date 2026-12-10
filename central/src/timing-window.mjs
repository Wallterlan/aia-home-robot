const fields=['receiveMs','transcribeMs','answerMs','synthesizeMs','firstAudioMs','firstPacketMs','totalMs','inputAudioMs','outputAudioMs'];
const percentile=(values,p)=>{const s=values.toSorted((a,b)=>a-b);return s.length?s[Math.min(s.length-1,Math.ceil(s.length*p)-1)]:null;};
// Session-local bounded timings only. Never stores speech, transcript or identity.
export class TimingWindow {
 constructor(limit=128){if(!Number.isInteger(limit)||limit<1||limit>1024)throw Error('Invalid timing window');this.limit=limit;this.samples=[];}
 add(value){if(!value||!Number.isFinite(value.totalMs)||value.totalMs<0)return false;const row={};for(const key of fields)if(Number.isFinite(value[key])&&value[key]>=0&&value[key]<3600000)row[key]=value[key];if(!('totalMs'in row))return false;this.samples.push(row);if(this.samples.length>this.limit)this.samples.shift();return true;}
 summary(){return {scope:'current_session_server_only',samples:this.samples.length,capacity:this.limit,stages:Object.fromEntries(fields.map(k=>{const v=this.samples.flatMap(s=>k in s?[s[k]]:[]);return [k,{samples:v.length,p50:percentile(v,.5),p95:percentile(v,.95)}];})),inputAudioSeconds:this.samples.reduce((n,s)=>n+(s.inputAudioMs||0),0)/1000,outputAudioSeconds:this.samples.reduce((n,s)=>n+(s.outputAudioMs||0),0)/1000,billingEstimate:false};}
}
