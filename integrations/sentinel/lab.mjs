import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdtemp,writeFile,readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname,join,resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { createSentinel } from './service.mjs';
import { verifyAudit } from './store.mjs';

export const dir=dirname(fileURLToPath(import.meta.url));
const root=join(dir,'..','..');
export const secret=()=>randomBytes(32).toString('hex');
export const roles=()=>({agent:secret(),reviewer:secret(),connector:secret()});
export async function listen(server){
  server.listen(0,'127.0.0.1');await once(server,'listening');
  return 'http://127.0.0.1:'+server.address().port;
}
async function port(){const s=createServer();const o=await listen(s);await new Promise(r=>s.close(r));return Number(new URL(o).port);}
export async function startGuard(scratch,policy=join(dir,'policy.yaml')) {
  const p=await port();
  const c=spawn(process.execPath,['dist/cli/index.js','engine'],{cwd:root,stdio:['ignore','ignore','pipe'],
    env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot??'',TEMP:tmpdir(),CB_STATE_DIR:join(scratch,'guard-state'),
      CB_ENGINE_PORT:String(p),CB_RULES:policy,CB_APPROVAL_SURFACE:'terminal'}});
  let stderr='';c.stderr.on('data',x=>{stderr+=x;});
  const engine='http://127.0.0.1:'+p;
  const close=async()=>{if(c.exitCode===null&&c.signalCode===null){c.kill();await once(c,'exit');}};
  for(let i=0;i<60;i++){
    if(c.exitCode!==null)break;
    try{if((await fetch(engine+'/health',{signal:AbortSignal.timeout(400)})).ok)return {engine,close};}catch{}
    await wait(70);
  }
  await close();
  throw Error('Start from a built GuardSaaB checkout (npm run build:engine). '+stderr.slice(-750));
}
export async function request(base,token,path,input) {
  const r=await fetch(base+path,{method:input?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(8000),
    headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:input?JSON.stringify(input):undefined});
  return {status:r.status,data:await r.json()};
}
export async function must(base,token,path,input){
  const r=await request(base,token,path,input);
  if(r.status>=300)throw Error(r.status+' '+r.data.error);
  return r.data;
}
export async function writeJSON(path,data){await writeFile(path,JSON.stringify(data,null,2)+'\n',{mode:0o600,flag:'wx'});}
export async function readJSON(path){return JSON.parse(await readFile(path,'utf8'));}
export async function startLab(scratch,custom={}){
  const guard=await startGuard(scratch,custom.policy);
  const identity=roles();
  const options={dataDir:join(scratch,'data'),keyDir:join(scratch,'private-signing'),engine:guard.engine,identities:identity,...custom};
  try{
    const app=createSentinel(options);const base=await listen(app.server);
    return {guard,app,base,identity,options};
  }catch(e){await guard.close();throw e;}
}
async function main(){
  let [, ,command='serve',arg]=process.argv;
  if(command==='demo'){
    const scratch=await mkdtemp(join(tmpdir(),'guardsaab-sentinel-'));
    const s=await startLab(scratch); let rl;
    const get=(who,path,body)=>must(s.base,s.identity[who],path,body);
    try {
      const initial=await get('agent','/case');
      console.log('SYNTHETIC CASE '+initial.caseId+': '+initial.openHypothesis);
      for(const source of ['identity','endpoint','change']){
        const investigation=await get('agent','/evidence',{source});
        console.log('Checked '+source+' → '+investigation.openHypothesis);
        if(source==='endpoint')console.log('REPLAN: '+investigation.replan);
      }
      const p=await get('agent','/proposal',{caseId:initial.caseId});
      const args={id:p.id,action:p.action};
      const blocked=await request(s.base,s.identity.connector,'/execute',args);
      if(blocked.status!==403||(await get('reviewer','/ticket')).ticket)throw Error('Expected deny with no ticket.');
      console.log('BEFORE APPROVAL: GuardSaaB blocked the request; no sandbox ticket.');
      console.log('Exact action under review: '+JSON.stringify(p.action));
      rl=createInterface({input:process.stdin,output:process.stdout});
      const answer=await rl.question('Type APPROVE to create this one sandbox ticket (anything else rejects): ');
      const approved=answer.trim()==='APPROVE';
      await get('reviewer','/review',{id:p.id,binding:p.binding,decision:approved?'approve':'reject'});
      if(!approved){console.log('Rejected. No ticket created.');return;}
      const created=await get('connector','/execute',args);
      const {ticket}=await get('connector','/ticket');
      if(ticket?.id!==created.id||ticket.binding!==p.binding)throw Error('Readback mismatch.');
      const replay=await request(s.base,s.identity.connector,'/execute',args);
      if(replay.status!==403)throw Error('Expected replay to be rejected.');
      const {entries,checkpoint,publicKey}=await get('reviewer','/audit');
      if(!verifyAudit(entries,checkpoint,publicKey))throw Error('Audit verification failed.');
      console.log('AFTER APPROVAL: verified one ticket '+ticket.id+'; replay blocked.');
      console.log('Audit checkpoint verified at sequence '+checkpoint.identity.seq+'.');
    } finally {rl?.close();await s.app.close();await s.guard.close();}
  } else if(command==='serve'){
    const scratch=await mkdtemp(join(tmpdir(),'guardsaab-sentinel-'));
    const s=await startLab(scratch);
    const mcp=join(scratch,'agent-only.json');const operator=join(scratch,'operator-local.json');
    await writeJSON(mcp,{base:s.base,token:s.identity.agent});
    await writeJSON(operator,{base:s.base,...s.identity});
    console.log('Sentinel is running on '+s.base+' with synthetic data only.');
    console.log('Codex MCP program args (use Node as the command):\n  '+join(dir,'mcp.mjs')+'\n  '+mcp);
    console.log('Reviewer console file (never pass this to the agent):\n  '+operator);
    console.log('Keep this window open. See HANDOFF.md for the laptop rehearsal.');
    const stop=async()=>{await s.app.close();await s.guard.close();};
    process.once('SIGINT',stop);process.once('SIGTERM',stop);
  } else {
    const c=await readJSON(resolve(arg));
    const read=(role,path,body)=>must(c.base,c[role],path,body);
    if(command==='status'){
      console.log(JSON.stringify({registry:await read('reviewer','/registry'),review:await read('reviewer','/proposal'),ticket:(await read('reviewer','/ticket')).ticket},null,2));
    } else if(command==='approve'||command==='reject'){
      const id=process.argv[4],binding=process.argv[5];
      if(!id||!binding)throw Error('Pass the proposal ID and full binding printed by status.');
      console.log(JSON.stringify(await read('reviewer','/review',{id,binding,decision:command}),null,2));
    } else if(command==='execute'){
      const {proposal}=await read('reviewer','/proposal');
      if(!proposal||proposal.status!=='approved')throw Error('An approved proposal is required; use status first.');
      const started=await read('connector','/execute',{id:proposal.id,action:proposal.action});
      const {ticket}=await read('connector','/ticket');
      if(ticket?.id!==started.id||ticket.binding!==proposal.binding)throw Error('Creation was not independently verified by readback.');
      console.log('Verified persisted sandbox ticket: '+ticket.id);
    } else if(command==='export'){
      const output=process.argv[4];if(!output)throw Error('Choose a new audit export path.');
      const data=await read('reviewer','/audit');
      await writeJSON(resolve(output),data);
      console.log('Saved audit export locally. Retain the checkpoint and public key separately for independent verification.');
    } else throw Error('Use demo, serve, status, approve, reject, execute, or export.');
  }
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) await main();
