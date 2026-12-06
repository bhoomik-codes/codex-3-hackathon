import { appendFile } from 'node:fs/promises';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { isAbsolute } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const engine = new URL(process.env.GUARDSAAB_ENGINE_URL ?? 'http://127.0.0.1:9000');
if (engine.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(engine.hostname)
    || engine.username || engine.password || engine.pathname !== '/' || engine.search || engine.hash) {
  throw new Error('The proof requires a loopback GuardSaaB engine origin.');
}
const receipt = process.env.GUARDSAAB_RECEIPT_FILE;
if (!receipt || !isAbsolute(receipt)) throw new Error('Set GUARDSAAB_RECEIPT_FILE to an absolute scratch file path.');
const sessionId = 'mcp-proof-' + randomUUID();
const reply = (text, isError = false) => ({ isError, content: [{ type: 'text', text }] });

function buildServer() {
  const mcp = new McpServer({ name: 'guardsaab-mcp-proof', version: '0.1.0' });
  for (const mode of ['allowed', 'blocked', 'review']) {
    mcp.registerTool('record_' + mode, {
      description: 'Request a harmless ' + mode + ' receipt in the local GuardSaaB proof. The tool only writes a line if GuardSaaB allows it.',
      inputSchema: { label: z.string().min(1).max(60).regex(/^[a-z0-9 _-]+$/i) },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    }, async ({ label }) => {
      let verdict;
      try {
        const response = await fetch(new URL('/intercept', engine), {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(35000),
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tool: 'guardsaab_demo_record_' + mode, input: { mode, label }, sessionId, approvalMode: 'hold' }),
        });
        if (!response.ok) return reply('NOT EXECUTED: policy engine unavailable.', true);
        const body = await response.json();
        verdict = body?.action;
      } catch {
        return reply('NOT EXECUTED: policy engine unavailable or timed out.', true);
      }
      if (verdict !== 'ALLOW') {
        return reply('NOT EXECUTED: GuardSaaB ' + (verdict === 'BLOCK' ? 'blocked the tool.' : 'did not grant approval.'), true);
      }
      const id = randomUUID();
      try {
        await appendFile(receipt, JSON.stringify({ id, mode, label, sessionId }) + '\n', { encoding: 'utf8', mode: 0o600 });
      } catch {
        return reply('Execution failed: could not write the local proof receipt.', true);
      }
      return reply('EXECUTED: ' + label + ' (receipt ' + id + ')');
    });
  }
  return mcp;
}

if (process.argv.includes('--http')) {
  const token = process.env.GUARDSAAB_MCP_TOKEN ?? '';
  const port = Number(process.env.GUARDSAAB_MCP_PORT ?? 8787);
  if (token.length < 32 || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('HTTP requires a random token of at least 32 characters and a valid port.');
  }
  const expected = Buffer.from('Bearer ' + token);
  const listener = createServer(async (req, res) => {
    if (req.headers.host !== '127.0.0.1:' + port && req.headers.host !== 'localhost:' + port) {
      res.writeHead(403).end(); return;
    }
    if (req.headers.origin || req.url !== '/mcp') { res.writeHead(req.url === '/mcp' ? 403 : 404).end(); return; }
    const sent = Buffer.from(req.headers.authorization ?? '');
    if (sent.length !== expected.length || !timingSafeEqual(sent, expected)) {
      res.writeHead(401, { 'WWW-Authenticate': 'Bearer' }).end(); return;
    }
    if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }).end(); return; }
    const chunks = [];
    let size = 0;
    try {
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 64 * 1024) { res.writeHead(413).end(); return; }
        chunks.push(chunk);
      }
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      const mcp = buildServer();
      res.on('close', () => { void mcp.close().catch(() => {}); });
      await mcp.connect(transport);
      await transport.handleRequest(req, res, JSON.parse(Buffer.concat(chunks).toString('utf8')));
    } catch {
      if (!res.headersSent) res.writeHead(400, {'Content-Type':'application/json'});
      if (!res.writableEnded) res.end(JSON.stringify({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Invalid request'}}));
    }
  });
  listener.headersTimeout = 10000;
  listener.requestTimeout = 15000;
  listener.listen(port, '127.0.0.1', () => console.error('GuardSaaB MCP proof listening on loopback.'));
} else {
  await buildServer().connect(new StdioServerTransport());
}
