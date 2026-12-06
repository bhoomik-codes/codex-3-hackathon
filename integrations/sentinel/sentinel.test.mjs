import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp,rm,writeFile,readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createSentinel } from './service.mjs';
import { verifyAudit } from './store.mjs';
import { ticketAction,caseId } from './case.mjs';
import { dir,listen,must,request,startLab,writeJSON } from './lab.mjs';
const read=async(lab,who,path,input)=>must(lab.base,lab.identity[who],path,input);
const result=async(lab,who,path,input)=>request(lab.base,lab.identity[who],path,input);
const action=({id,action})=>({id,action});
async function proposal(lab){
  for(const source of ['identity','endpoint','change'])await read(lab,'agent','/evidence',{source});
  return read(lab,'agent','/proposal',{caseId});
}
const decision=(lab,p,d='approve')=>read(lab,'reviewer','/review',{id:p.id,binding:p.binding,decision:d});
const physical=(lab)=>{
  const db=new DatabaseSync(join(lab.options.dataDir,'sentinel.sqlite'),{readOnly:true});
  try{return db.prepare('SELECT COUNT(*) AS n FROM tickets').get().n;} finally{db.close();}
};
async function withLab(fn,configure=async()=>({})){
  const scratch=await mkdtemp(join(tmpdir(),'ga-sentinel-qa-'));let lab;
  try{lab=await startLab(scratch,await configure(scratch));await fn(lab,scratch);}
  finally{
    if(lab){if(lab.app.server.listening)await lab.app.close();await lab.guard.close();}
    await rm(scratch,{recursive:true,force:true});
  }
}

test('real MCP investigation, guarded approval, signed audit and restart',async t=>{
  await withLab(async(lab,scratch)=>{
    const config=join(scratch,'agent-only.json');
    await writeJSON(config,{base:lab.base,token:lab.identity.agent});
    const tr=new StdioClientTransport({command:process.execPath,args:[join(dir,'mcp.mjs'),config],stderr:'pipe'});
    tr.stderr?.resume();
    const mcp=new Client({name:'sentinel-cloud-check',version:'0.1.0'});
    await mcp.connect(tr);
    const run=async(name,args={})=>{let r=await mcp.callTool({name,arguments:args});assert.equal(r.isError,false,JSON.stringify(r));return JSON.parse(r.content[0].text);};
    let p,ticket,bundle;
    try {
      await t.test('live tool registry and MCP expose only the four scoped agent tools',async()=>{
        assert.deepEqual((await mcp.listTools()).tools.map(x=>x.name).sort(),['case_read','evidence_read','ticket_propose','ticket_readback']);
        assert.equal((await read(lab,'reviewer','/registry')).gateway,'reachable');
        assert.equal((await run('case_read')).next,'identity');
        assert.equal((await result(lab,'agent','/evidence',{source:'change'})).status,409);
        assert.equal((await result(lab,'agent','/proposal',{caseId})).status,409);
      });
      await t.test('conflicting endpoint evidence changes the next check and lowers severity only after corroboration',async()=>{
        assert.equal((await run('evidence_read',{source:'identity'})).next,'endpoint');
        const replanned=await run('evidence_read',{source:'endpoint'});
        assert.equal(replanned.next,'change');
        assert.match(replanned.replan,/conflicts/);
        assert.equal(replanned.severity,'undetermined');
        const checked=await run('evidence_read',{source:'change'});
        assert.equal(checked.next,null);assert.equal(checked.severity,'low');
        assert.match(checked.openHypothesis,/not established/);
        assert.deepEqual(checked.evidence.map(x=>x.id),['CH-01','ID-01','ID-02','EP-01']);
        p=await run('ticket_propose',{caseId});assert.equal(p.status,'proposed');
      });
      await t.test('role restrictions and review before action: denied request physically creates no ticket',async()=>{
        assert.equal((await result(lab,'agent','/review',{id:p.id,binding:p.binding,decision:'approve'})).status,403);
        assert.equal((await result(lab,'reviewer','/execute',action(p))).status,403);
        assert.equal((await result(lab,'connector','/execute',action(p))).status,403);
        assert.equal(await run('ticket_readback').then(x=>x.ticket),null);
        assert.equal(physical(lab),0);
      });
      await t.test('exact approval binding, single execution under concurrency, independent readback',async()=>{
        assert.equal((await result(lab,'reviewer','/review',{id:p.id,binding:'incorrect',decision:'approve'})).status,409);
        await decision(lab,p);
        assert.equal((await result(lab,'connector','/execute',{id:p.id,action:{...p.action,title:'Different title'}})).status,403);
        assert.equal(physical(lab),0);
        const attempts=await Promise.all([result(lab,'connector','/execute',action(p)),result(lab,'connector','/execute',action(p))]);
        assert.equal(attempts.filter(x=>x.status===201).length,1);
        assert.equal(physical(lab),1);
        ticket=(await read(lab,'connector','/ticket')).ticket;
        assert.equal(ticket.id,attempts.find(x=>x.status===201).data.id);
        assert.equal(ticket.binding,p.binding);
        assert.equal((await run('ticket_readback')).ticket.id,ticket.id);
        console.log('  Receipt: denied → 0 tickets; approved and repeated → 1 verified sandbox ticket');
      });
      await t.test('audit links evidence, approval, verified outcome; independent checkpoint detects edits and truncation',async()=>{
        const gateway=(await readFile(join(scratch,'guard-state','audit.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
        assert.ok(gateway.some(x=>x.tool==='sentinel_sandbox_ticket_unapproved'&&x.action==='BLOCK'));
        assert.ok(gateway.some(x=>x.tool==='sentinel_sandbox_ticket_approved'&&x.action==='ALLOW'));
        bundle=await read(lab,'reviewer','/audit');
        assert.deepEqual(['replanned','human_approved','ticket_created','ticket_readback'].map(k=>bundle.entries.some(x=>x.body.kind===k)),[true,true,true,true]);
        assert.ok(verifyAudit(bundle.entries,bundle.checkpoint,bundle.publicKey));
        assert.equal(verifyAudit(bundle.entries.slice(0,-1),bundle.checkpoint,bundle.publicKey),false);
        const changed=structuredClone(bundle.entries);changed[0].body.kind='changed';
        assert.equal(verifyAudit(changed,bundle.checkpoint,bundle.publicKey),false);
        const db=lab.app.store.db;
        assert.throws(()=>db.prepare('DELETE FROM audit WHERE seq=1').run(),/append only/);
      });
    } finally {await mcp.close();}
    await t.test('ticket and signing identity survive a complete service restart',async()=>{
      await lab.app.close();
      lab.app=createSentinel(lab.options);lab.base=await listen(lab.app.server);
      const next=await read(lab,'reviewer','/audit');
      assert.equal(next.publicKey,bundle.publicKey);
      assert.equal((await read(lab,'reviewer','/ticket')).ticket.id,ticket.id);
      assert.equal((await result(lab,'connector','/execute',action(p))).status,403);
      assert.equal(physical(lab),1);
    });
  });
});
test('rejected and expired approvals never create a ticket',async()=>{
  await withLab(async lab=>{
    const p=await proposal(lab);await decision(lab,p,'reject');
    assert.equal((await result(lab,'connector','/execute',action(p))).status,403);assert.equal(physical(lab),0);
  });
  let time=Date.now();
  await withLab(async lab=>{
    const p=await proposal(lab);await decision(lab,p);time+=60100;
    assert.equal((await result(lab,'connector','/execute',action(p))).status,403);assert.equal(physical(lab),0);
  },async()=>({now:()=>time}));
});
test('engine unreachable fails closed even with valid human approval',async()=>{
  await withLab(async lab=>{
    const p=await proposal(lab);await decision(lab,p);await lab.guard.close();
    assert.equal((await result(lab,'connector','/execute',action(p))).status,503);
    assert.equal((await read(lab,'reviewer','/registry')).gateway,'offline');
    assert.equal(physical(lab),0);
  });
});
test('GuardSaaB explicit BLOCK overrides a valid human approval',async()=>{
  await withLab(async lab=>{
    const p=await proposal(lab);await decision(lab,p);
    assert.equal((await result(lab,'connector','/execute',action(p))).status,403);
    assert.equal(physical(lab),0);
  },async scratch=>{
    const policy=join(scratch,'deny.yaml');
    await writeFile(policy,'default: BLOCK\nrules: []\n');return {policy};
  });
});
