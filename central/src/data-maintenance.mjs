import {inspectDataLock,acquireDataLock} from './data-lock.mjs';
import {readFileSync,writeFileSync,mkdirSync,existsSync,lstatSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';import {createHash} from 'node:crypto';
import {validateState,initialState,normalize} from './state.mjs';import {RequestLedger,validateLedger} from './request-ledger.mjs';
const digest=x=>createHash('sha256').update(typeof x==='string'||Buffer.isBuffer(x)?x:JSON.stringify(x)).digest('hex');
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const need=(v,s)=>{if(!v)throw Error(s);};
export function auditState(state){
 validateState(state);const readings=state.settings.readings||[];need(Array.isArray(readings)&&readings.length<=100,'Catálogo de leituras inválido.');const readingIds=new Set();for(const r of readings){need(typeof r.id==='string'&&r.id&&!readingIds.has(r.id)&&typeof r.reference==='string'&&typeof r.translation==='string'&&typeof r.source==='string'&&typeof r.text==='string'&&r.text.length>0&&r.text.length<=1800,'Passagem inválida.');readingIds.add(r.id);}for(const r of [...state.routines,...state.jobs.filter(j=>['pending','ready','awaiting'].includes(j.state))])if(r.readingId)need(readingIds.has(r.readingId),'Uma rotina ou aviso aponta para passagem ausente.');const ids=new Set(),names=new Set(),profiles=new Set(state.profiles.map(p=>p.id)),jobs=new Set(state.jobs.map(j=>j.id));
 const checkId=x=>{need(uuid(x.id)&&!ids.has(x.id),'Identificador inválido ou repetido.');ids.add(x.id);};
 for(const p of state.profiles){checkId(p);need(!names.has(normalize(p.name)),'Nome de perfil repetido.');names.add(normalize(p.name));need(p.name.trim().length>0&&p.name.length<=60,'Nome inválido.');for(const m of p.memories){checkId(m);need(typeof m.key==='string'&&m.key.length<=80&&typeof m.value==='string'&&m.value.length<=1000,'Lembrança inválida.');}for(const item of p.items){checkId(item);need(typeof item.text==='string'&&item.text.length<=500,'Item inválido.');}}
 for(const key of ['routines','jobs','deliveries','media'])for(const x of state[key]){checkId(x);if(key!=='media')need(profiles.has(x.profileId),'Referência de pessoa ausente.');if(key==='deliveries')need(jobs.has(x.jobId),'Referência de aviso ausente.');}
 for(const r of state.routines)need(/^([01]\d|2[0-3]):[0-5]\d$/.test(r.at)&&Array.isArray(r.days)&&r.days.length>0&&r.days.every(n=>Number.isInteger(n)&&n>=0&&n<=6)&&typeof r.enabled==='boolean','Rotina inválida.');
 for(const j of state.jobs)need(Number.isFinite(Date.parse(j.dueAt))&&typeof j.label==='string'&&j.label.length<=500,'Aviso inválido.');
 return state;
}
const safeRead=(path,max)=>{const s=lstatSync(path);need(s.isFile()&&!s.isSymbolicLink()&&s.size<=max,'Arquivo de dados inválido.');return readFileSync(path);};
export function seal(payload){return {format:'AIA-DATA-1',payload,sha256:digest(payload)};}
export function verify(bundle){
 need(bundle?.format==='AIA-DATA-1'&&digest(bundle.payload)===bundle.sha256,'Checksum do backup não confere.');const b=bundle.payload;auditState(b.state);
 need(typeof b.label==='string'&&/^[a-z0-9_-]{1,30}$/.test(b.label),'Nome de origem inválido.');
 need(b.media&&typeof b.media==='object'&&!Array.isArray(b.media),'Catálogo inválido.');
 need(Object.keys(b.media).length===b.state.media.length,'Catálogo incompleto.');
 for(const image of b.state.media){const text=b.media[image.id];need(typeof text==='string'&&text.length===153600&&/^[A-Za-z0-9+/]+={0,2}$/.test(text)&&Buffer.from(text,'base64').length===115200,'Imagem incompleta.');}
 need(Array.isArray(b.legacyNotes)&&b.legacyNotes.length<=50,'Notas antigas inválidas.');if(b.ledger)validateLedger(b.ledger);for(const n of b.legacyNotes)need(uuid(n.id)&&typeof n.text==='string'&&n.text.length<=500,'Nota antiga inválida.');return b;
}
export function snapshotDirectory(directory,{label='local',quiesced=false,now=()=>new Date()}={}){
 need(quiesced,'Pare o serviço ou use snapshot consistente antes do backup.');need(inspectDataLock(directory).state==='free','O armazenamento está bloqueado por uma central ou precisa de recuperação.');const dir=resolve(directory);need(lstatSync(dir).isDirectory()&&!lstatSync(dir).isSymbolicLink(),'Diretório inválido.');
 const lock=acquireDataLock(dir);try{
 const raw=safeRead(join(dir,'aia-state.json'),4000000),state=auditState(JSON.parse(raw));const media={};
 if(state.media.length)need(lstatSync(join(dir,'media')).isDirectory()&&!lstatSync(join(dir,'media')).isSymbolicLink(),'Diretório de imagens inválido.');
 for(const x of state.media){need(uuid(x.id),'Imagem inválida.');media[x.id]=safeRead(join(dir,'media',x.id+'.rgb565'),115200).toString('base64');}
 const ledger=existsSync(join(dir,'aia-request-ledger.json'))?JSON.parse(safeRead(join(dir,'aia-request-ledger.json'),2000000)):null;
 if(ledger)new RequestLedger(dir);
 const notes=new Map();for(const f of ['notes.json','notes-unassigned.json'])if(existsSync(join(dir,f)))for(const n of JSON.parse(safeRead(join(dir,f),100000))){need(!notes.has(n.id)||digest(notes.get(n.id))===digest(n),'Notas antigas conflitantes.');notes.set(n.id,n);}const legacyNotes=[...notes.values()];
 need(raw.equals(safeRead(join(dir,'aia-state.json'),4000000)),'A memória mudou durante a cópia.');
 return seal({label,createdAt:now().toISOString(),state,media,ledger,legacyNotes});
 }finally{lock.release();}
}
export function writeBackup(bundle,file){verify(bundle);writeFileSync(file,JSON.stringify(bundle),{flag:'wx',mode:0o600});return {sha256:bundle.sha256,profiles:bundle.payload.state.profiles.length};}
export function readBackup(file){const b=JSON.parse(safeRead(file,22000000));verify(b);return b;}
export function migrationPlan(bundles,{selectProfiles={},usePrimarySettings=false,assignLegacyNotes={}}={}){
 need(Array.isArray(bundles)&&bundles.length>0&&bundles.length<=3,'Use uma a três origens.');const inputs=bundles.map(verify);need(new Set(inputs.map(b=>b.label)).size===inputs.length,'Origens repetidas.');
 for(const [key,source] of Object.entries(selectProfiles))need(inputs.some(b=>b.label===source&&b.state.profiles.some(p=>p.id===key||normalize(p.name)===key)),'Seleção de perfil sem origem correspondente.');
 const state=initialState();state.settings=structuredClone(inputs[0].state.settings);state.pet=structuredClone(inputs[0].state.pet);const conflicts=[],media={},rows=new Map();let lastNow=0;
 const selected=new Map(),choices=[],acceptedOwners=new Set();
 for(const b of inputs)for(const p of b.state.profiles){const key=normalize(p.name),prior=selected.get(key)||[...selected.values()].find(x=>x.profile.id===p.id),choice=selectProfiles[p.id]||selectProfiles[key];
  if(choice&&choice!==b.label){choices.push({source:b.label,id:p.id,action:'excluded_by_selection'});continue;}
  if(prior&&digest(prior.profile)!==digest(p)){conflicts.push({kind:'profile',name:key,sources:[prior.source,b.label],id:p.id});continue;}
  if(!prior)selected.set(key,{source:b.label,profile:structuredClone(p)});acceptedOwners.add(b.label+':'+p.id);
 }
 state.profiles=[...selected.values()].map(x=>x.profile);const sourceOwner=acceptedOwners;
 const add=(key,item,source)=>{const prior=state[key].find(x=>x.id===item.id);if(prior&&digest(prior)!==digest(item))conflicts.push({kind:key,id:item.id,source});else if(!prior)state[key].push(structuredClone(item));};
 for(const b of inputs){
  if(!usePrimarySettings&&digest(b.state.settings)!==digest(state.settings))conflicts.push({kind:'settings',source:b.label});
  for(const key of ['routines','jobs','deliveries'])for(const item of b.state[key])if(sourceOwner.has(b.label+':'+item.profileId))add(key,item,b.label);
  for(const item of b.state.media){add('media',item,b.label);if(media[item.id]&&media[item.id]!==b.media[item.id])conflicts.push({kind:'image',id:item.id,source:b.label});else media[item.id]=b.media[item.id];}
  if(b.ledger){lastNow=Math.max(lastNow,b.ledger.lastNow);for(const row of b.ledger.rows){const prior=rows.get(row.id);if(prior&&digest(prior)!==digest(row))conflicts.push({kind:'request',id:row.id,source:b.label});else rows.set(row.id,row);}}
  if(b.legacyNotes.length){const owner=state.profiles.find(p=>p.id===assignLegacyNotes[b.label]);
   if(!owner)conflicts.push({kind:'unassigned_legacy_notes',source:b.label,count:b.legacyNotes.length});
   else for(const n of b.legacyNotes){need(uuid(n.id)&&typeof n.text==='string'&&n.text.length<=500,'Nota antiga invalida.');const item={id:n.id,kind:'note',text:n.text,state:'open',dueAt:null,createdAt:n.created};const old=owner.items.find(x=>x.id===n.id);if(old&&digest(old)!==digest(item))conflicts.push({kind:'note',id:n.id,source:b.label});else if(!old)owner.items.push(item);}
  }
 }
 const readingIds=new Set((state.settings.readings||[]).map(r=>r.id));for(const r of [...state.routines,...state.jobs.filter(j=>['pending','ready','awaiting'].includes(j.state))])if(r.readingId&&!readingIds.has(r.readingId))conflicts.push({kind:'missing_reading',id:r.readingId,owner:r.profileId});
 if(!conflicts.length)auditState(state);
 return {ready:conflicts.length===0,conflicts,choices,bundle:seal({label:'merged',createdAt:new Date().toISOString(),state,media,ledger:rows.size?{schema:1,lastNow,rows:[...rows.values()]}:null,legacyNotes:[]})};
}
export function restoreToNewDirectory(bundle,destination){
 const b=structuredClone(verify(bundle));delete b.state.printerWatch;const dir=resolve(destination);need(!existsSync(dir),'Destino já existe; restaure em uma pasta nova.');
 // A delivery in flight is uncertain. Never replay it after restore/import.
 for(const j of b.state.jobs)if(['ready','awaiting'].includes(j.state)){j.state='missed';j.reason='restored_delivery_uncertain';}
 for(const d of b.state.deliveries)if(['pending','claimed'].includes(d.state))d.state='cancelled';
 mkdirSync(dir,{mode:0o700});try{
  writeFileSync(join(dir,'aia-state.json'),JSON.stringify(b.state,null,2),{flag:'wx',mode:0o600});mkdirSync(join(dir,'media'),{mode:0o700});
  for(const im of b.state.media)writeFileSync(join(dir,'media',im.id+'.rgb565'),Buffer.from(b.media[im.id],'base64'),{flag:'wx',mode:0o600});
  if(b.ledger){writeFileSync(join(dir,'aia-request-ledger.json'),JSON.stringify(b.ledger),{flag:'wx',mode:0o600});new RequestLedger(dir);}
  if(b.legacyNotes.length)writeFileSync(join(dir,'notes-unassigned.json'),JSON.stringify(b.legacyNotes),{flag:'wx',mode:0o600});
  auditState(JSON.parse(readFileSync(join(dir,'aia-state.json'))));
  writeFileSync(join(dir,'RESTORE.json'),JSON.stringify({sourceChecksum:bundle.sha256,deliveriesNotReplayed:true,credentialsIncluded:false},null,2),{mode:0o600});
 }catch(e){rmSync(dir,{recursive:true,force:true});throw e;}
 return {directory:dir,profiles:b.state.profiles.length,images:b.state.media.length,deliveriesNotReplayed:true};
}
