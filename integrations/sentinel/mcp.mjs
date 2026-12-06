import { readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
const config=JSON.parse(readFileSync(process.argv[2],'utf8'));
const base=new URL(config.base);
if(base.protocol!=='http:'||base.hostname!=='127.0.0.1'||base.username||base.password||base.pathname!=='/'||base.search||base.hash)throw Error('Expected a loopback Sentinel service');
async function api(path,body) {
  const r=await fetch(new URL(path,base),{method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(8000),
    headers:{authorization:'Bearer '+config.token,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
  return {ok:r.ok,data:await r.json()};
}
const mcp=new McpServer({name:'guardsaab-sentinel',version:'0.1.0'});
const wrap=(path,body)=>async(input)=>{
  try{const r=await api(path,body?input:undefined);return {isError:!r.ok,content:[{type:'text',text:JSON.stringify(r.data)}]};}
  catch{return {isError:true,content:[{type:'text',text:'Sentinel local service unavailable.'}]};}
};
mcp.registerTool('case_read',{description:'Read the current synthetic Sentinel case, observations, and recommended next source.',inputSchema:{}},wrap('/case'));
mcp.registerTool('evidence_read',{description:'Read the next planned synthetic source and update the investigation.',inputSchema:{source:z.enum(['identity','endpoint','change'])}},wrap('/evidence',true));
mcp.registerTool('ticket_propose',{description:'Propose a sandbox review ticket for this synthetic case. Does not create it. Human review is separate.',inputSchema:{caseId:z.literal('SYN-104')}},wrap('/proposal',true));
mcp.registerTool('ticket_readback',{description:'Read the persisted sandbox ticket if an approved connector created it.',inputSchema:{}},wrap('/ticket'));
mcp.server.oninitialized=()=>{void api('/mcp-connected',{transport:'stdio'}).catch(()=>{});};
await mcp.connect(new StdioServerTransport());
