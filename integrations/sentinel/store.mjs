import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const canonical = x => Array.isArray(x) ? '['+x.map(canonical).join(',')+']' : x && typeof x==='object'
  ? '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}' : JSON.stringify(x);
export const digest=x=>createHash('sha256').update(canonical(x)).digest('hex');
export const genesis='0'.repeat(64);

export function openStore(dataDir,keyDir) {
  mkdirSync(dataDir,{recursive:true,mode:0o700});
  mkdirSync(keyDir,{recursive:true,mode:0o700});
  const keyPath=join(keyDir,'sentinel-signing.key');
  const dbPath=join(dataDir,'sentinel.sqlite');
  if (!existsSync(keyPath)) {
    if (existsSync(dbPath)) throw new Error('Signing key missing for existing data. Preserve the database and recover the matching key.');
    const {privateKey}=generateKeyPairSync('ed25519');
    writeFileSync(keyPath,privateKey.export({type:'pkcs8',format:'pem'}),{flag:'wx',mode:0o600});
  }
  const key=createPrivateKey(readFileSync(keyPath));
  const pub=createPublicKey(key).export({type:'spki',format:'pem'}).toString();
  const db=new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    PRAGMA busy_timeout=4000;
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS audit (seq INTEGER PRIMARY KEY, body TEXT NOT NULL, hash TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS audit_no_edit BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT,'append only'); END;
    CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT,'append only'); END;
    CREATE TABLE IF NOT EXISTS approvals (id TEXT PRIMARY KEY, proposal TEXT UNIQUE NOT NULL, action TEXT NOT NULL,
      binding TEXT NOT NULL, by_actor TEXT NOT NULL, expires INTEGER NOT NULL, status TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS tickets (id TEXT PRIMARY KEY, case_id TEXT UNIQUE NOT NULL,
      approval TEXT UNIQUE NOT NULL, binding TEXT NOT NULL, body TEXT NOT NULL);
  `);
  const row=db.prepare("SELECT value FROM meta WHERE key='signer'").get();
  if(row && row.value!==digest(pub)){db.close();throw new Error('Signing key does not match this store.');}
  if(!row) db.prepare("INSERT INTO meta VALUES ('signer',?)").run(digest(pub));
  function tx(fn){ db.exec('BEGIN IMMEDIATE'); try { const r=fn();db.exec('COMMIT');return r; }catch(e){db.exec('ROLLBACK');throw e;} }
  function log(kind,actor,details) {
    const head=db.prepare('SELECT seq,hash FROM audit ORDER BY seq DESC LIMIT 1').get();
    const body={seq:(head?.seq??0)+1, previous:head?.hash??genesis, at:new Date().toISOString(),kind,actor,details};
    const hash=digest(body);
    db.prepare('INSERT INTO audit VALUES (?,?,?)').run(body.seq,JSON.stringify(body),hash);
    return {body,hash};
  }
  function checkpoint() {
    const head=db.prepare('SELECT seq,hash FROM audit ORDER BY seq DESC LIMIT 1').get();
    const identity={schema:'sentinel-checkpoint-v1',seq:head?.seq??0,hash:head?.hash??genesis,publicKeyFingerprint:digest(pub)};
    return {identity,signature:sign(null,Buffer.from(canonical(identity)),key).toString('base64')};
  }
  const entries=()=>db.prepare('SELECT body,hash FROM audit ORDER BY seq').all().map(r=>({body:JSON.parse(r.body),hash:r.hash}));
  const ticket=()=>{const r=db.prepare('SELECT body FROM tickets WHERE case_id=?').get('SYN-104');return r?JSON.parse(r.body):null;};
  return {db,tx,log,checkpoint,entries,ticket,pub};
}
export function verifyAudit(entries, checkpoint, pinnedPublicKey) {
  if (!Array.isArray(entries)) return false;
  let seq=0,head=genesis;
  for (const {body,hash} of entries) {
    if (!body || body.seq!==++seq || body.previous!==head || digest(body)!==hash) return false;
    head=hash;
  }
  const i=checkpoint?.identity;
  return Boolean(i?.schema==='sentinel-checkpoint-v1' && i.seq===seq && i.hash===head &&
    i.publicKeyFingerprint===digest(pinnedPublicKey) &&
    verify(null,Buffer.from(canonical(i)),pinnedPublicKey,Buffer.from(checkpoint.signature,'base64')));
}
