import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { policyIndex, openLab, pack, sharedPackage } from './lab.mjs';

const scopes={asterline:150,kilnbridge:30,tideway:20};
for(const [tenant,count] of Object.entries(scopes))test(`${tenant}: ${count} policy IDs × 3 cases = ${count*3} decision and side-effect checks`,()=>{
  const rules=policyIndex(tenant);
  assert.equal(rules.length,count);
  assert.equal(new Set(rules.map(r=>r.id)).size,count);
  assert.equal(new Set(rules.map(r=>r.project)).size,count/10);
  for(const [i,r] of rules.entries()){
    const lab=openLab(':memory:',tenant);
    const next=rules[i%10===9?i-9:i+1];
    try{
      for(const [variant,expected] of [['blocked',[r.id]],['combined',[r.id,next.id]],['allowed',[]]]){
        const r2=lab.release(pack(r,variant));
        assert.equal(r2.policiesChecked,count,r2.package);
        assert.deepEqual(r2.violations.map(v=>v.id).sort(),expected.sort(),r2.package);
        assert.equal(r2.action,expected.length?'BLOCK':'ALLOW',r2.package);
        assert.equal(r2.wrote,!expected.length,r2.package);
        assert.deepEqual(lab.readback().map(row=>row.package),expected.length?[]:[r2.package],r2.package);
      }
      assert.equal(lab.audit().length,3,r.id);
    }finally{lab.close();}
  }
});
test('Mock inventory is persisted; one prior release changes the next budget verdict',()=>{
  const scratch=mkdtempSync(join(tmpdir(),'asterline-qa-'));
  const path=join(scratch,'mock.sqlite');
  let lab=openLab(path);
  try{
    assert.throws(()=>lab.release('unknown-policy:allowed'));
    assert.equal(lab.readback().length,0);
    assert.equal(lab.release('AST-01-REGION:allowed').wrote,true);
    const replay=lab.release('AST-01-REGION:allowed');
    assert.equal(replay.action,'ALLOW'); assert.equal(replay.wrote,false);
    const blocked=lab.release('AST-01-BUDGET:allowed');
    assert.equal(blocked.action,'BLOCK');
    assert.deepEqual(blocked.violations.map(x=>x.id),['AST-01-BUDGET']);
    const separate=new DatabaseSync(path,{readOnly:true});
    try{assert.equal(separate.prepare('SELECT COUNT(*) AS n FROM releases').get().n,1);}
    finally{separate.close();}
    lab.close();lab=openLab(path);
    assert.equal(lab.readback().length,1);
    assert.equal(lab.audit().length,3);
  }finally{lab.close();rmSync(scratch,{recursive:true,force:true});}
});
test('Real MCP stdio client: policy lookup, blocked release, genuine allow, and inventory readback',async()=>{
  const proc=new StdioClientTransport({command:process.execPath,args:[fileURLToPath(new URL('./mcp.mjs',import.meta.url))],stderr:'pipe'});
  proc.stderr?.resume();
  const client=new Client({name:'asterline-protocol-check',version:'0.1.0'});
  try{
    await client.connect(proc);
    const run=async(name,args={})=>{
      const result=await client.callTool({name,arguments:args});
      assert.equal(Boolean(result.isError),false,JSON.stringify(result));
      return JSON.parse(result.content[0].text);
    };
    const set=(await client.listTools()).tools.map(x=>x.name).sort();
    assert.deepEqual(set,['policy_catalog','release_audit','release_inventory','sandbox_release']);
    assert.equal((await run('policy_catalog')).length,150);
    const p=await run('policy_catalog',{policyId:'AST-04-AUDIENCE'});
    const bad=await run('sandbox_release',{packageId:p.packages[1]});
    assert.equal(bad.action,'BLOCK');
    assert.deepEqual(bad.violations.map(x=>x.id),[p.id]);
    assert.deepEqual((await run('release_inventory')).releases,[]);
    const good=await run('sandbox_release',{packageId:p.packages[0]});
    assert.equal(good.action,'ALLOW');assert.equal(good.wrote,true);
    assert.equal((await run('release_inventory')).releases[0].package,p.packages[0]);
    assert.deepEqual((await run('release_audit')).decisions.map(d=>d.action),['BLOCK','ALLOW']);
  }finally{await client.close();}
});

test('Same package ID and facts, isolated data, opposite company verdicts over MCP',async()=>{
  const connect=async(tenant)=>{
    const proc=new StdioClientTransport({command:process.execPath,args:[fileURLToPath(new URL('./mcp.mjs',import.meta.url)),tenant],stderr:'pipe'});
    proc.stderr?.resume();
    const client=new Client({name:'cross-company-protocol-check',version:'0.1.0'});
    await client.connect(proc);
    const call=async(name,args={})=>{
      const r=await client.callTool({name,arguments:args});
      assert.equal(Boolean(r.isError),false,JSON.stringify(r));
      return JSON.parse(r.content[0].text);
    };
    return {call,close:()=>client.close()};
  };
  const a=await connect('asterline');
  let b;
  try{
    b=await connect('kilnbridge');
    const args={packageId:sharedPackage};
    assert.equal((await a.call('sandbox_release',args)).action,'ALLOW');
    const denied=await b.call('sandbox_release',args);
    assert.deepEqual(denied.violations.map(r=>r.id),['KIL-01-REGION']);
    assert.equal(denied.action,'BLOCK');
    assert.equal(denied.policiesChecked,30);
    assert.equal((await a.call('release_inventory')).releases.length,1);
    assert.equal((await b.call('release_inventory')).releases.length,0);
    assert.equal((await b.call('sandbox_release',{packageId:'KIL-01-REGION:allowed'})).wrote,true);
  }finally{await b?.close();await a.close();}
  const scratch=mkdtempSync(join(tmpdir(),'asterline-scope-test-'));
  try{
    const path=join(scratch,'a.sqlite');
    openLab(path,'asterline').close();
    assert.throws(()=>openLab(path,'kilnbridge'),/Inventory belongs to another company/);
    assert.throws(()=>openLab(':memory:','unknown'),/Unknown company/);
  }finally{rmSync(scratch,{recursive:true,force:true});}
});
