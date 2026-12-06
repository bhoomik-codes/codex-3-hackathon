import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');

async function until(fn) {
  for (let i = 0; i < 70; i++) {
    try { const v = await fn(); if (v) return v; } catch {}
    await sleep(60);
  }
  throw new Error('Condition did not become true');
}
test('real MCP stdio tools: block, allow, review, and fail closed', { timeout: 30000 }, async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'guardsaab-mcp-proof-'));
  const receipt = join(scratch, 'receipts.jsonl');
  const portProbe = createServer().listen(0, '127.0.0.1');
  await once(portProbe, 'listening');
  const port = portProbe.address().port;
  await new Promise(resolve => portProbe.close(resolve));
  const origin = 'http://127.0.0.1:' + port;
  const engine = spawn(process.execPath, ['dist/cli/index.js','engine'], {
    cwd: root, stdio: ['ignore', 'ignore', 'pipe'], env: { PATH: process.env.PATH, CB_ENGINE_PORT: String(port),
      CB_RULES: join(here, 'policy.yaml'), CB_STATE_DIR: scratch, CB_APPROVAL_SURFACE: 'dashboard', CB_TTL_MS: '2500' },
  });
  let stderr = '';
  engine.stderr.on('data', x => { stderr += x; });
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(here,'server.mjs')],
    stderr: 'pipe', env: { GUARDSAAB_ENGINE_URL: origin, GUARDSAAB_RECEIPT_FILE: receipt } });
  transport.stderr?.resume();
  const client = new Client({name:'guardsaab-proof-client',version:'0.1.0'});
  const rows = async () => {
    try { return (await readFile(receipt, 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse); }
    catch(e) { if (e.code === 'ENOENT') return []; throw e; }
  };
  const call = (name, label) => client.callTool({name:'record_'+name,arguments:{label}});
  const post = (path, body) => fetch(origin+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const pending = async () => (await (await fetch(origin+'/pending')).json()).pending[0];
  const stop = async () => { if (engine.exitCode === null && engine.signalCode === null) { engine.kill('SIGTERM'); await once(engine,'exit'); } };
  try {
    try { await until(async () => (await fetch(origin+'/health')).ok); }
    catch (e) { throw new Error('GuardSaaB did not start: '+stderr, {cause:e}); }
    await client.connect(transport);
    await t.test('tool discovery returns the three registered tools', async () => {
      assert.deepEqual((await client.listTools()).tools.map(x=>x.name).sort(), ['record_allowed','record_blocked','record_review']);
    });
    await t.test('explicit denial leaves no receipt', async () => {
      const denied = await call('blocked','blocked-test');
      assert.equal(denied.isError,true); assert.match(denied.content[0].text,/blocked/i); assert.deepEqual(await rows(),[]);
    });
    await t.test('explicit allow writes exactly one receipt', async () => {
      const allowed=await call('allowed','allowed-test');
      assert.equal(allowed.isError,false); assert.deepEqual((await rows()).map(x=>x.label),['allowed-test']);
    });
    await t.test('review waits without writing; approval writes once', async () => {
      const result=call('review','review-test');
      const hold=await until(pending);
      assert.equal((await rows()).length,1);
      assert.equal((await post('/decision',{type:'decision',violationId:hold.id,action:'ALLOW'})).ok,true);
      assert.equal((await result).isError,false);
      assert.deepEqual((await rows()).map(x=>x.label),['allowed-test','review-test']);
    });
    await t.test('explicit reviewer rejection leaves no receipt', async () => {
      const result=call('review','review-denied');
      const hold=await until(pending);
      assert.equal((await post('/decision',{type:'decision',violationId:hold.id,action:'BLOCK'})).ok,true);
      assert.equal((await result).isError,true);
      assert.equal((await rows()).length,2);
    });
    await t.test('review times out without executing', async () => {
      const result=await call('review','review-timeout');
      assert.equal(result.isError,true); assert.equal((await rows()).length,2);
    });
    await t.test('invalid tool arguments never reach the action', async () => {
      await assert.rejects(async()=>{const r=await call('allowed','!'.repeat(70)); if(r.isError) throw new Error('invalid input');},/invalid/i);
      assert.equal((await rows()).length,2);
    });
    await t.test('audit records include explicit deny and allow', async () => {
      const events=(await readFile(join(scratch,'audit.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
      assert.ok(events.some(x=>x.action==='ALLOW'&&x.tool==='guardsaab_demo_record_allowed'));
      assert.ok(events.some(x=>x.action==='BLOCK'&&x.tool==='guardsaab_demo_record_blocked'));
    });
    await t.test('authenticated Streamable HTTP runs the same GuardSaaB gate', async () => {
      const probe = createServer().listen(0,'127.0.0.1'); await once(probe,'listening');
      const httpPort=probe.address().port; await new Promise(r=>probe.close(r));
      const url = new URL('http://127.0.0.1:'+httpPort+'/mcp');
      const token=randomBytes(32).toString('hex');
      const httpReceipt=join(scratch,'http-receipts.jsonl');
      const http=spawn(process.execPath,[join(here,'server.mjs'),'--http'],{stdio:'ignore',env:{PATH:process.env.PATH,
        GUARDSAAB_ENGINE_URL:origin,GUARDSAAB_RECEIPT_FILE:httpReceipt,
        GUARDSAAB_MCP_TOKEN:token,GUARDSAAB_MCP_PORT:String(httpPort)}});
      const remote=new Client({name:'guardsaab-http-client',version:'0.1.0'});
      try {
        await until(async () => (await fetch(url)).status===401);
        await remote.connect(new StreamableHTTPClientTransport(url,{requestInit:{headers:{Authorization:'Bearer '+token}}}));
        assert.equal((await remote.listTools()).tools.length,3);
        assert.equal((await remote.callTool({name:'record_blocked',arguments:{label:'http-blocked'}})).isError,true);
        await assert.rejects(readFile(httpReceipt),{code:'ENOENT'});
        assert.equal((await remote.callTool({name:'record_allowed',arguments:{label:'http-allowed'}})).isError,false);
        assert.equal(JSON.parse((await readFile(httpReceipt,'utf8')).trim()).label,'http-allowed');
      } finally {
        await remote.close().catch(()=>{});
        if(http.exitCode===null&&http.signalCode===null){http.kill('SIGTERM');await once(http,'exit');}
      }
    });
    await t.test('engine offline means no receipt', async () => {
      await stop(); const failed=await call('allowed','offline-test');
      assert.equal(failed.isError,true); assert.match(failed.content[0].text,/unavailable/i); assert.equal((await rows()).length,2);
    });
  } finally { await client.close().catch(()=>{}); await stop(); await rm(scratch,{recursive:true,force:true}); }
});
