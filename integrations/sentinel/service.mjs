import { createServer } from 'node:http';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isAbsolute } from 'node:path';
import { assessment, caseId, records, ticketAction, workspace } from './case.mjs';
import { digest, openStore } from './store.mjs';
export const registry = Object.freeze([
  {tool:'case_read', role:'agent', scope:'synthetic evidence only'},
  {tool:'evidence_read', role:'agent', scope:'fixture source allowlist, planned order'},
  {tool:'ticket_propose', role:'agent', scope:'fixed sandbox queue only; creates no ticket'},
  {tool:'ticket_review', role:'reviewer', scope:'approve or reject one exact proposed action'},
  {tool:'ticket_commit', role:'connector', scope:'GuardSaaB verdict and unexpired one-use approval required'},
  {tool:'ticket_readback', role:'agent, reviewer, connector', scope:'read persisted ticket for this case'},
]);
const roleConfig={agent:'SENTINEL_AGENT_TOKEN',reviewer:'SENTINEL_REVIEWER_TOKEN',connector:'SENTINEL_CONNECTOR_TOKEN'};
const error=(status,message)=>Object.assign(new Error(message),{status});
const equal=(a,b)=>{ const x=Buffer.from(a??'');const y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y); };
const tokenId={agent:'agent:sentinel-case-reader',reviewer:'human:demo-reviewer',connector:'svc:sandbox-tickets'};
const bind=(action,actor)=>digest({workspace, requester:tokenId.agent, executor:actor, action});

async function body(req) {
  const chunks=[];let bytes=0;
  for await(const c of req){bytes+=c.length;if(bytes>8192)throw error(413,'Request exceeds 8 KiB');chunks.push(c);}
  try {const v=JSON.parse(Buffer.concat(chunks));if (!v||typeof v!=='object'||Array.isArray(v)) throw Error();return v;}
  catch {throw error(400,'Expected a JSON object');}
}
function keys(obj,expected){ if(Object.keys(obj).sort().join(';')!==expected.split(';').sort().join(';')) throw error(400,'Unexpected request fields'); }

export function createSentinel({dataDir,keyDir,engine,identities,ttlMs=60000,now=Date.now}) {
  if(!isAbsolute(dataDir)||!isAbsolute(keyDir)) throw Error('Use absolute local directories.');
  const url=new URL(engine);
  if(url.protocol!=='http:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash||url.hostname!=='127.0.0.1') throw Error('Use a loopback GuardSaaB origin.');
  if(Object.values(identities).some(x=>typeof x!=='string'||x.length<32)||new Set(Object.values(identities)).size!==3) throw Error('Configure three distinct local role tokens.');
  const store=openStore(dataDir,keyDir);
  const select=(id)=>store.db.prepare('SELECT * FROM approvals WHERE id=?').get(id);
  const view=(row)=>({id:row.id, action:JSON.parse(row.action), binding:row.binding, status:row.status, expiresAt:row.expires||null});
  const peek=(key)=>store.db.prepare('SELECT value FROM meta WHERE key=?').get(key)?.value;
  const put=(key,value)=>store.db.prepare('INSERT INTO meta VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key,String(value));
  const index=()=>Number(peek('evidence-count')??1);
  const audit=(kind,who,fields)=>store.tx(()=>store.log(kind,who,fields));
  function state(){return assessment(records.slice(0,index()));}
  async function guard(approved,context) {
    try {
      const r=await fetch(new URL('/intercept',url),{method:'POST',redirect:'error',signal:AbortSignal.timeout(2500),
        headers:{'content-type':'application/json'},
        body:JSON.stringify({tool:'sentinel_sandbox_ticket_'+(approved?'approved':'unapproved'),
          input:context,sessionId:'sentinel-'+caseId,approvalMode:'ask'})});
      if(!r.ok)return 'UNAVAILABLE';
      const v=(await r.json())?.action;
      return v==='ALLOW'?'ALLOW':v==='BLOCK'?'BLOCK':'NOT_ALLOWED';
    }catch{return 'UNAVAILABLE';}
  }
  function candidate(id,action) {
    const row=typeof id==='string'?select(id):null;
    if(!row||row.status!=='approved'||row.expires<=now()||digest(action)!==digest(ticketAction)
      ||row.binding!==bind(action,tokenId.connector)) return null;
    return row;
  }
  const server=createServer(async(req,res)=>{
    const reply=(code,data)=>{res.writeHead(code,{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(data));};
    try {
      if(!/^127\.0\.0\.1:\d+$/.test(req.headers.host??'')||req.headers.origin) throw error(403,'Local clients only');
      const role=Object.entries(identities).find(([,v])=>equal(req.headers.authorization,'Bearer '+v))?.[0];
      if(!role)throw error(401,'Sign in with a local role token');
      const actor=tokenId[role];const route=req.method+' '+req.url;
      function requireRole(expected){if(role!==expected)throw error(403,'This role cannot use that tool');}
      if(route==='GET /registry'){
        let gateway='offline';
        try{if((await fetch(new URL('/health',url),{signal:AbortSignal.timeout(1000)})).ok)gateway='reachable';}catch{}
        return reply(200,{workspace,gateway,tools:registry,lastMcpConnection:peek('mcp-last')??null,localOnly:true});
      }
      if(route==='POST /mcp-connected'){
        requireRole('agent'); const b=await body(req);keys(b,'transport');
        if(b.transport!=='stdio')throw error(400,'Unsupported transport');
        store.tx(()=>{put('mcp-last',new Date(now()).toISOString());store.log('mcp_connected',actor,{transport:b.transport});});
        return reply(200,{ok:true});
      }
      if(route==='GET /case')return reply(200,state());
      if(route==='POST /evidence'){
        requireRole('agent');const b=await body(req);keys(b,'source');
        if(!state().next||b.source!==state().next)throw error(409,'Read the next planned source shown in the case');
        store.tx(()=>{
          put('evidence-count',index()+1);
          store.log('evidence_read',actor,{id:records[index()-1].id,source:b.source});
          if(b.source==='endpoint')store.log('replanned',actor,{basis:'EP-01',next:'change'});
        });
        return reply(200,state());
      }
      if(route==='POST /proposal'){
        requireRole('agent');const b=await body(req);keys(b,'caseId');
        if(b.caseId!==caseId||state().next)throw error(409,'Finish collecting this case evidence before proposing');
        const row=store.tx(()=>{
          const prev=store.db.prepare('SELECT * FROM approvals WHERE proposal=?').get(caseId);
          if(prev)return prev;
          const id=randomUUID();const binding=bind(ticketAction,tokenId.connector);
          store.db.prepare('INSERT INTO approvals VALUES (?,?,?,?,?,?,?)').run(id,caseId,JSON.stringify(ticketAction),binding,'',0,'proposed');
          store.log('ticket_proposed',actor,{id,binding,action:ticketAction,evidence:records.map(x=>x.id)});
          return select(id);
        });
        return reply(200,view(row));
      }
      if(route==='GET /proposal'){
        requireRole('reviewer');const row=store.db.prepare('SELECT * FROM approvals WHERE proposal=?').get(caseId);
        return reply(200,{proposal:row?view(row):null, case:state()});
      }
      if(route==='POST /review'){
        requireRole('reviewer');const b=await body(req);keys(b,'id;binding;decision');
        const row=store.tx(()=>{
          const current=select(b.id);
          if(!current||current.status!=='proposed'||current.binding!==b.binding)throw error(409,'Proposal or binding is not current');
          if(!['approve','reject'].includes(b.decision))throw error(400,'Expected approve or reject');
          const status=b.decision==='approve'?'approved':'rejected';
          store.db.prepare('UPDATE approvals SET by_actor=?,expires=?,status=? WHERE id=?').run(actor,status==='approved'?now()+ttlMs:0,status,b.id);
          store.log('human_'+status,actor,{id:b.id,binding:b.binding});
          return select(b.id);
        });
        return reply(200,view(row));
      }
      if(route==='POST /execute'){
        requireRole('connector');const b=await body(req);keys(b,'id;action');
        const valid=candidate(b.id,b.action);
        // The tool identifier and policy facts are chosen server-side, not supplied by an agent.
        const verdict=await guard(Boolean(valid),{caseId,workspace,binding:valid?.binding??null});
        if(!valid||verdict!=='ALLOW'){
          audit('execution_denied',actor,{caseId,verdict,reason:valid?'gateway_denied':'approval_missing_expired_used_or_mismatch'});
          throw error(verdict==='UNAVAILABLE'?503:403,'Ticket not created: approval or GuardSaaB verdict did not permit execution');
        }
        const ticket=store.tx(()=>{
          if(!candidate(b.id,b.action)){
            store.log('execution_denied',actor,{caseId,reason:'approval_changed_while_checking_policy'});
            return null;
          }
          const saved={id:'TKT-'+randomUUID(),action:ticketAction,approval:b.id,binding:valid.binding};
          store.db.prepare('INSERT INTO tickets VALUES (?,?,?,?,?)').run(saved.id,caseId,b.id,valid.binding,JSON.stringify(saved));
          store.db.prepare("UPDATE approvals SET status='used' WHERE id=?").run(b.id);
          store.log('ticket_created',actor,{id:saved.id,binding:valid.binding,verdict});
          return saved;
        });
        if(!ticket)throw error(409,'Already used or expired; no ticket created');
        return reply(201,{id:ticket.id,requiresReadback:true});
      }
      if(route==='GET /ticket'){
        const ticket=store.ticket();
        if(ticket&&role==='connector')audit('ticket_readback',actor,{id:ticket.id,binding:ticket.binding});
        return reply(200,{ticket});
      }
      if(route==='GET /audit'){
        requireRole('reviewer');return reply(200,{entries:store.entries(),checkpoint:store.checkpoint(),publicKey:store.pub});
      }
      throw error(404,'Unknown Sentinel route');
    }catch(e){
      if(!e?.status)console.error('Sentinel request failed:',e?.message);
      if(!res.writableEnded)reply(e?.status??500,{error:e?.status?e.message:'Internal local demo error'});
    }
  });
  server.headersTimeout=5000;server.requestTimeout=10000;
  return {server,store,close:()=>new Promise((resolve,reject)=>server.close(e=>{store.db.close();e?reject(e):resolve();}))};
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1]){
  const s=createSentinel({dataDir:process.env.SENTINEL_DATA_DIR,keyDir:process.env.SENTINEL_KEY_DIR,engine:process.env.SENTINEL_GUARD_URL,
    identities:Object.fromEntries(Object.entries(roleConfig).map(([k,v])=>[k,process.env[v]]))});
  const port=Number(process.env.SENTINEL_PORT??19191);
  s.server.listen(port,'127.0.0.1',()=>console.error('Sentinel local demo listening on '+port));
}
