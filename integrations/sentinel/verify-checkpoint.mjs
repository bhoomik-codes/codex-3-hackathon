import {readFile} from 'node:fs/promises';
import {verifyAudit} from './store.mjs';
const [exportFile,pinnedKeyFile]=process.argv.slice(2);
if(!exportFile||!pinnedKeyFile)throw Error('Usage: node verify-checkpoint.mjs <audit-export.json> <independently-pinned-public-key.pem>');
try{
  const bundle=JSON.parse(await readFile(exportFile,'utf8'));
  const pinned=await readFile(pinnedKeyFile,'utf8');
  if(!verifyAudit(bundle.entries,bundle.checkpoint,pinned))throw Error('Hash chain, checkpoint signature, or signer does not match.');
  console.log('Verified checkpoint and '+bundle.entries.length+' audit entries against the pinned public key.');
}catch(e){console.error('NOT VERIFIED: '+e.message);process.exitCode=1;}
