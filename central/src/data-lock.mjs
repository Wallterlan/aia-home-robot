import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,lstatSync,existsSync,chmodSync} from 'node:fs';
import {join,resolve} from 'node:path';
const file=dir=>join(resolve(dir),'.aia-writer.sqlite');
const busy=e=>e?.errcode===5||e?.errcode===6||/locked|busy/i.test(e?.message||'');
function safeFile(path){if(existsSync(path)){const s=lstatSync(path);if(s.isSymbolicLink()||!s.isFile())throw Error('data_lock_invalid');}}
// A tiny, separate SQLite database holds an OS-backed exclusive transaction.
// No conversation/profile data are stored here. Process exit releases ownership;
// the lock file must never be unlinked while any central may still be running.
export function acquireDataLock(dir){const root=resolve(dir);mkdirSync(root,{recursive:true,mode:0o700});if(lstatSync(root).isSymbolicLink()||!lstatSync(root).isDirectory())throw Error('data_directory_invalid');const path=file(root);safeFile(path);let db;
 try{db=new DatabaseSync(path,{timeout:0});chmodSync(path,0o600);db.exec('PRAGMA journal_mode=DELETE; BEGIN EXCLUSIVE;');db.exec('CREATE TABLE IF NOT EXISTS ownership_guard (id INTEGER PRIMARY KEY)');}
 catch(e){try{db?.close();}catch{}if(busy(e))throw Error('data_writer_already_locked');throw Error('data_lock_invalid');}
 let released=false;return {status:()=>({state:released?'free':'held'}),release(){if(released)return;try{db.exec('ROLLBACK');}finally{db.close();released=true;}}};
}
export function inspectDataLock(dir){const path=file(dir);if(!existsSync(path))return {state:'free'};let db;
 try{safeFile(path);db=new DatabaseSync(path,{timeout:0});db.exec('BEGIN EXCLUSIVE; ROLLBACK;');return {state:'free'};}
 catch(e){return {state:busy(e)?'held':'invalid'};}
 finally{try{db?.close();}catch{}}
}
