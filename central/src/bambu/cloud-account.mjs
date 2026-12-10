import {randomUUID} from 'node:crypto';
import {lstatSync,readFileSync} from 'node:fs';

// These are service endpoints, never a URL supplied by the model or a report.
const endpoints={global:{api:'https://api.bambulab.com',mqtt:'us.mqtt.bambulab.com'},china:{api:'https://api.bambulab.cn',mqtt:'cn.mqtt.bambulab.com'}};
function tokenClaims(authToken){
 if(typeof authToken!=='string')throw Error('invalid_token');
 if(authToken.split('.').length!==3)return null;
 let p;try{p=JSON.parse(Buffer.from(authToken.split('.')[1],'base64url'));}catch{throw Error('invalid_token');}
 if(!p||typeof p!=='object'||Array.isArray(p))throw Error('invalid_token');
 return p;
}
// Metadata only, never proof of authentication. A token without an exp claim
// still requires acceptance by the Bambu account and MQTT endpoints.
export function cloudAccessExpiresAt(c){
 const p=tokenClaims(c?.authToken);if(!p||p.exp===undefined)return null;
 const at=p.exp*1000;
 if(!Number.isFinite(p.exp)||!Number.isFinite(at)||at<=0||at>Number.MAX_SAFE_INTEGER)throw Error('cloud_login_expired');
 return at;
}
export function validateCloudConfig(c,{clock=Date.now}={}){
 if(!c||!Object.hasOwn(endpoints,c.region)||!/^\d[A-Z0-9]{10,25}$/.test(c.serial)||!/^u_\d{1,24}$/.test(c.username)||typeof c.authToken!=='string'||c.authToken.length<32||c.authToken.length>8192||/[\s\x00-\x1f\x7f]/.test(c.authToken))throw Error('cloud_credentials_required');
 const p=tokenClaims(c.authToken);
 if(p){
  // Decoding is an early consistency check, NOT authentication. The Bambu
  // HTTPS account check and MQTT server must independently accept the token.
  if(p.username&&p.username!==c.username)throw Error('account_mismatch');
  const expiresAt=cloudAccessExpiresAt(c);
  if(expiresAt!==null&&expiresAt<=clock()+30000)throw Error('cloud_login_expired');
 }
 if(c.centralUrl){let u;try{u=new URL(c.centralUrl);}catch{throw Error('central_config');}if(u.protocol!=='https:'||u.username||u.password||u.pathname!=='/'||u.search||u.hash||typeof c.relayToken!=='string'||c.relayToken.length<24)throw Error('central_config');}
 return c;
}
export function readCloudConfig(file,options={}){
 const st=lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||(st.mode&0o077))throw Error('private_config_required');
 return validateCloudConfig(JSON.parse(readFileSync(file,'utf8')),options);
}
export function cloudMqttOptions(c,{clock=Date.now}={}){
 validateCloudConfig(c,{clock});
 return {host:endpoints[c.region].mqtt,servername:endpoints[c.region].mqtt,port:8883,protocol:'mqtts',username:c.username,password:c.authToken,
  clientId:'aia_monitor_'+randomUUID().replaceAll('-','').slice(0,12),protocolVersion:4,clean:true,keepalive:30,connectTimeout:10000,
  reconnectPeriod:30000,reconnectOnConnackError:false,resubscribe:false,queueQoSZero:false,rejectUnauthorized:true};
}
export async function verifyCloudAccount(c,{fetcher=fetch,clock=Date.now,signal}={}){
 validateCloudConfig(c,{clock});
 // One account-device listing at startup, not repetitive job-history polling.
 const response=await fetcher(endpoints[c.region].api+'/v1/iot-service/api/user/bind',{
  method:'GET',redirect:'error',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(10000)]):AbortSignal.timeout(10000),
  headers:{Authorization:'Bearer '+c.authToken,Accept:'application/json','User-Agent':'AIA-PrinterMonitor/18','X-BBL-Client-Name':'aia-printer-monitor','X-BBL-Client-Type':'homeautomation'}
 });
 if(!response.ok){await response.body?.cancel();throw Error([401,403].includes(response.status)?'cloud_access_rejected':response.status===429?'cloud_rate_limited':'cloud_unavailable');}
 let size=0,parts=[];
 try{for await(const part of response.body){size+=part.length;if(size>262144)throw Error('cloud_response_limit');parts.push(part);}}
 catch{await response.body?.cancel().catch(()=>{});throw Error('cloud_response_invalid');}
 let data;try{data=JSON.parse(Buffer.concat(parts));}catch{throw Error('cloud_response_invalid');}
 if(!Array.isArray(data.devices))throw Error('cloud_response_invalid');
 const device=data.devices.find(d=>d?.dev_id===c.serial);
 if(!device)throw Error('printer_not_in_account');
 // Account/online flags alone never prove a print is complete.
 return {accountVerified:true,printerMatched:true,online:device.online===true,telemetryVerified:false,readOnly:true};
}
