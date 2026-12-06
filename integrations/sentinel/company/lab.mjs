import { JsonLogicPolicyEngine } from '../../../dist/policy/engine.js';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tenants } from './programs.mjs';

export const pack=(rule,variant)=>`${rule.id}:${variant}`;
function company(tenantId){
  if(!Object.hasOwn(tenants,tenantId))throw Error('Unknown company; choose asterline, kilnbridge or tideway.');
  return tenants[tenantId];
}
const shared=Object.freeze({project:'reef-watch',...tenants.asterline.rules[0].baseline});
function packages(tenant){
  const byProject=Map.groupBy(tenant.rules,r=>r.project);
  const fixtures=new Map();
  for(const r of tenant.rules){
    // MCP takes only a package reference. These staged records come from the local fixture store.
    const allowed={project:r.project,...r.baseline};
    if('projectedDailyMiB' in allowed&&r.field!=='projectedDailyMiB')allowed.projectedDailyMiB-=3;
    const blocked={...allowed,[r.field]:r.fail};
    const group=byProject.get(r.project);
    const next=group[(group.indexOf(r)+1)%group.length];
    fixtures.set(pack(r,'allowed'),Object.freeze(allowed));
    fixtures.set(pack(r,'blocked'),Object.freeze(blocked));
    fixtures.set(pack(r,'combined'),Object.freeze({...blocked,[next.field]:next.fail}));
  }
  if(tenant.id!=='tideway')fixtures.set('SHARED-REEF:asia-south',shared);
  return fixtures;
}
export const policyIndex=(tenant='asterline')=>company(tenant).rules
  .map(({id,title,project,name,description})=>({id,title,project,name,description}));
export const sharedPackage='SHARED-REEF:asia-south';

// A private, local inventory, not an AWS service, external publisher, or command runner.
export function openLab(path=':memory:',tenantId='asterline') {
  const tenant=company(tenantId);
  const fixtures=packages(tenant);
  const scratch=mkdtempSync(join(tmpdir(),'asterline-policy-'));
  let engine;
  try{
    const file=join(scratch,'rules.yaml');
    writeFileSync(file,JSON.stringify(tenant.policy));
    engine=new JsonLogicPolicyEngine(file); // JSON is valid YAML.
  }finally{rmSync(scratch,{recursive:true,force:true});}
  const db=new DatabaseSync(path);
  db.exec(`CREATE TABLE IF NOT EXISTS lab_owner (id INTEGER PRIMARY KEY CHECK(id=1), company TEXT NOT NULL);
           CREATE TABLE IF NOT EXISTS releases (package TEXT PRIMARY KEY, project TEXT NOT NULL);
           CREATE TABLE IF NOT EXISTS decisions (id INTEGER PRIMARY KEY, package TEXT NOT NULL, result TEXT NOT NULL);
           CREATE TRIGGER IF NOT EXISTS no_decision_update BEFORE UPDATE ON decisions BEGIN SELECT RAISE(ABORT,'append-only demo audit'); END;
           CREATE TRIGGER IF NOT EXISTS no_decision_delete BEFORE DELETE ON decisions BEGIN SELECT RAISE(ABORT,'append-only demo audit'); END;`);
  db.prepare('INSERT OR IGNORE INTO lab_owner VALUES (1,?)').run(tenantId);
  if(db.prepare('SELECT company FROM lab_owner').get()?.company!==tenantId){
    db.close();throw Error('Inventory belongs to another company.');
  }
  const readback=()=>db.prepare('SELECT package,project FROM releases ORDER BY package').all();
  const audit=()=>db.prepare('SELECT id,result FROM decisions ORDER BY id').all().map(({id,result})=>({id,...JSON.parse(result)}));
  function release(id){
    if(typeof id!=='string'||!fixtures.has(id))throw new Error('Unknown staged package. Read the policy catalog to find valid package IDs.');
    const staged=fixtures.get(id);
    db.exec('BEGIN IMMEDIATE');
    try{
      // Daily usage comes from the actual mock inventory, not the agent. The fixture's projected value
      // encodes pre-staged daily usage + this package. Earlier sandbox releases add 1 MiB each.
      const usage=db.prepare('SELECT COUNT(*) AS n FROM releases WHERE project=?').get(staged.project).n;
      const existing=Boolean(db.prepare('SELECT 1 FROM releases WHERE package=?').get(id));
      const projectedDailyMiB=staged.projectedDailyMiB===undefined?undefined:
        staged.projectedDailyMiB+(existing?Math.max(0,usage-1):usage);
      const verdict=engine.checkCompanyAction(tenant.tool,{...staged,projectedDailyMiB});
      const violations=verdict.matches.filter(v=>v.action==='BLOCK').map(({id,description})=>({id,description}));
      const expectedAllow=verdict.matches.some(v=>v.id===tenant.allowId&&v.action==='ALLOW');
      const permitted=verdict.fallback==='BLOCK'&&expectedAllow&&violations.length===0;
      const result={company:tenantId,package:id,project:staged.project,action:permitted?'ALLOW':'BLOCK',
        policiesChecked:verdict.checked-1,violations,...(projectedDailyMiB===undefined?{}:{projectedDailyMiB}),wrote:false};
      if(permitted){
        result.wrote=db.prepare('INSERT OR IGNORE INTO releases VALUES (?,?)').run(id,staged.project).changes===1;
      }
      db.prepare('INSERT INTO decisions (package,result) VALUES (?,?)').run(id,JSON.stringify(result));
      db.exec('COMMIT');
      return result;
    }catch(e){db.exec('ROLLBACK');throw e;}
  }
  return {release,readback,audit,close:()=>db.close()};
}
function demo(policy,tenantId){
  const tenant=company(tenantId);
  const r=tenant.rules.find(r=>r.id===policy);
  if(!r)throw Error('Unknown policy ID. Run the catalog command for IDs.');
  const lab=openLab(':memory:',tenantId);
  try {
    console.log(`${tenant.name} / ${r.title} / ${r.id}: ${r.description}`);
    console.log('Inventory before:',JSON.stringify(lab.readback()));
    console.log('Noncompliant:',JSON.stringify(lab.release(pack(r,'blocked'))));
    console.log('Inventory after block:',JSON.stringify(lab.readback()));
    console.log('Compliant:',JSON.stringify(lab.release(pack(r,'allowed'))));
    console.log('Inventory after allow:',JSON.stringify(lab.readback()));
  }finally{lab.close();}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [, ,cmd='demo',arg,arg2]=process.argv;
  if(cmd==='demo')demo(arg??'AST-01-REGION',arg2??'asterline');
  else if(cmd==='catalog')for(const tenantId of (arg?[arg]:Object.keys(tenants))){
    console.log(`\n${company(tenantId).name}`);
    for(const r of policyIndex(tenantId))console.log(`${r.id}  ${r.title}: ${r.description}`);
  } else if(cmd==='compare'){
    console.log('Same package, same facts, different company policy: '+sharedPackage);
    for(const tenantId of ['asterline','kilnbridge']){
      const lab=openLab(':memory:',tenantId);
      try{console.log(company(tenantId).name,JSON.stringify(lab.release(sharedPackage)), 'Inventory:',JSON.stringify(lab.readback()));}
      finally{lab.close();}
    }
  } else throw Error('Use demo [policy ID] [company], catalog [company], or compare');
}
