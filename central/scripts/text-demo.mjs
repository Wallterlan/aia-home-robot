// Uses the local head-compatible text route, without recording or playing audio.
const host=process.env.C3_HOST,port=Number(process.env.C3_PORT||8787);
if(!['127.0.0.1','localhost','::1'].includes(host)||!Number.isInteger(port)||port<1||port>65535)
  throw Error('This demo is restricted to a local server.');
const token=process.env.C3_DEVICE_TOKEN;
if(!token||token.length<24)throw Error('Run npm run configure first.');
const base=`http://${host==='::1'?'[::1]':host}:${port}`;
const response=await fetch(base+'/v1/text',{
  method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
  headers:{Authorization:`Bearer ${token}`,'Content-Type':'text/plain'},
  body:process.argv.slice(2).join(' ')||'Olá, AIA!'
});
if(!response.ok)throw Error(`Local demo failed (${response.status}).`);
console.log(await response.text());

