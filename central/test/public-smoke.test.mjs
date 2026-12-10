import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {buildIndependentServer} from '../src/start-independent.mjs';

const TOKEN='synthetic-test-device-'.repeat(3);
class Response extends EventEmitter{
  statusCode=0;headersSent=false;writableEnded=false;destroyed=false;parts=[];headers={};
  writeHead(status,headers){this.statusCode=status;this.headers=headers;this.headersSent=true;return this;}
  write(data){this.parts.push(Buffer.from(data));return true;}
  end(data){if(data!==undefined)this.write(data);this.writableEnded=true;this.emit('finish');return this;}
  get text(){return Buffer.concat(this.parts).toString();}
}
async function fixture(run,extra={}){
  const dataDir=mkdtempSync(join(tmpdir(),'aia-public-'));
  const server=buildIndependentServer({dataDir,timezone:'America/Fortaleza',provider:'mock',token:TOKEN,...extra});
  async function request(path,{method='GET',body='',headers={}}={}){
    const req=new PassThrough();Object.assign(req,{url:path,method,httpVersion:'1.1',headers,complete:false});
    req.once('end',()=>{req.complete=true;});
    const res=new Response();const done=server.listeners('request')[0](req,res);
    queueMicrotask(()=>req.end(body));await done;
    const deadline=performance.now()+3000;
    while(!res.writableEnded){assert.ok(performance.now()<deadline,'Response deadline');await new Promise(resolve=>setImmediate(resolve));}
    return res;
  }
  try{await run({server,request});}finally{server.emit('close');rmSync(dataDir,{recursive:true,force:true});}
}
test('public health contains no profile, account or credential state',()=>fixture(async({request})=>{
  const res=await request('/health');assert.equal(res.statusCode,200);assert.deepEqual(JSON.parse(res.text),{ok:true});
}));
test('private routes reject missing credentials without calling a provider',()=>fixture(async({request})=>{
  const res=await request('/v1/text',{method:'POST',body:'hello',headers:{'content-type':'text/plain'}});
  assert.equal(res.statusCode,401);assert.ok(!res.text.includes(TOKEN));
}));
test('mock text conversation works without an AI key or device',()=>fixture(async({request})=>{
  const res=await request('/v1/text',{method:'POST',body:'Olá, AIA!',headers:{authorization:`Bearer ${TOKEN}`,'content-type':'text/plain'}});
  assert.equal(res.statusCode,200);assert.ok(res.text.length>0);assert.ok(!res.text.includes(TOKEN));
}));
test('browser origins do not bypass central authentication',()=>fixture(async({request})=>{
  const res=await request('/v1/text',{method:'POST',body:'hello',headers:{authorization:`Bearer ${TOKEN}`,'content-type':'text/plain',origin:'https://example.invalid'}});
  assert.equal(res.statusCode,403);
}));
test('body, Bluetooth handoff and Pi sessions are off unless explicitly configured',()=>fixture(async({server,request})=>{
  assert.equal(server.independent.physicalBody,false);assert.equal(server.independent.bluetooth,false);
  assert.equal(server.independent.handoff,false);assert.equal(server.independent.raspberry,null);
  assert.equal((await request('/v2/raspberry/state')).statusCode,404);
}));
test('credential reuse between services is rejected',()=>{
  assert.throws(()=>buildIndependentServer({token:TOKEN,adminToken:TOKEN}),/distinct_device/);
});
test('Pi binding requires an explicitly selected profile',()=>{
  assert.throws(()=>buildIndependentServer({token:TOKEN,raspberryToken:'synthetic-pi-'.repeat(4)}),/explicit_raspberry_binding/);
});
test('physical body configuration cannot silently activate in independent mode',()=>{
  assert.throws(()=>buildIndependentServer({token:TOKEN,bodyRelayToken:'synthetic-body-token'}),/physical_body_not_enabled/);
});

