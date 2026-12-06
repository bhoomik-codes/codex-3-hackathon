import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { openLab, policyIndex, sharedPackage } from './lab.mjs';

const tenant=process.argv[2]??'asterline';
const lab=openLab(':memory:',tenant);
const mcp=new McpServer({name:'guardsaab-'+tenant,version:'0.1.0'});
const reply=(value,isError=false)=>({isError,content:[{type:'text',text:JSON.stringify(value)}]});
mcp.registerTool('policy_catalog',{
  description:'List fictional company policies; optionally pass an exact policy ID to retrieve it with staged test package IDs.',
  inputSchema:{policyId:z.string().max(50).optional()},
},async({policyId})=>{
  const catalog=policyIndex(tenant);
  if(!policyId)return reply(catalog);
  if(policyId===sharedPackage&&tenant!=='tideway')return reply({company:tenant,packageId:sharedPackage,description:'Identical staged action shared across the two demo companies.'});
  const p=catalog.find(r=>r.id===policyId);
  return p?reply({...p,packages:['allowed','blocked','combined'].map(x=>`${p.id}:${x}`)}):reply({error:'Unknown policy ID'},true);
});
mcp.registerTool('sandbox_release',{
  description:'Attempt a mock staged company action. Only a pre-staged package ID is accepted. A BLOCK creates no inventory row. No shell, cloud account or external publishing.',
  inputSchema:{packageId:z.string().max(80)},
},async({packageId})=>{
  try{return reply(lab.release(packageId));}catch{return reply({error:'Release not performed. Check the package ID and local service.'},true);}
});
mcp.registerTool('release_inventory',{
  description:'Read the mock release inventory independently of the release tool response; named packages appear only after a permitted write.',
  inputSchema:{},
},async()=>reply({company:tenant,releases:lab.readback()}));
mcp.registerTool('release_audit',{
  description:'Read the most recent 20 structured decisions from this session.',
  inputSchema:{},
},async()=>reply({decisions:lab.audit().slice(-20)}));
await mcp.connect(new StdioServerTransport());
