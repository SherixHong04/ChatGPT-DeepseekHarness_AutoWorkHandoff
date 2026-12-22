// Add only the optional Antigravity route after the user enables the desktop plugin.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {geminiReady} from '../dist/src/antigravity.js';
import {toolsConfig} from '../dist/src/task-tools.js';
import {checkedRoot,resourcePath} from '../dist/src/packet.js';
const root=checkedRoot(fileURLToPath(new URL('../',import.meta.url)));
const runtime=checkedRoot(resourcePath(root,'.local/runtime'));
const workspaceRoot=checkedRoot(resourcePath(runtime,'gemini-copies')),queueRoot=checkedRoot(resourcePath(runtime,'gemini-state'));
const bridge=JSON.parse(fs.readFileSync(path.join(os.homedir(),'.gemini/config/plugins/work-handoff/bridge.json'),'utf8'));
if(bridge.runtime!==runtime || bridge.queueRoot!==queueRoot || bridge.workspaceRoot!==workspaceRoot || !geminiReady(bridge))
  throw Error('Enable this installation of Work Handoff in Antigravity before configuring GPT.');
const config=resourcePath(runtime,'tools.local.json');
const original=fs.readFileSync(config,'utf8'),value=JSON.parse(original),current=toolsConfig(value);
if(current.store!==resourcePath(runtime,'tool-records.sqlite') || current.db!==resourcePath(runtime,'tasks.sqlite') ||
   (current.workerRouting && current.workerRouting.defaultProvider!=='harness'))throw Error('Unsupported custom deployment. No changes.');
const prior=current.workerRouting?.antigravity?.chatManagement;
if(prior && (prior.workspaceRoot!==workspaceRoot || prior.queueRoot!==queueRoot))throw Error('Existing Antigravity route differs.');
const routing=value.workerRouting??{defaultProvider:'harness'};
value.workerRouting={...routing,antigravity:{chatManagement:prior??{workspaceRoot,queueRoot,enabledAt:Date.now()}}};
toolsConfig(value);
const apply=process.argv[2]==='--apply';
if(!prior && apply){
  const backup=resourcePath(runtime,'before-antigravity-'+randomUUID()+'.json',false);
  fs.writeFileSync(backup,original,{flag:'wx'});
  const temp=resourcePath(runtime,'tools-'+randomUUID()+'.tmp',false);
  fs.writeFileSync(temp,JSON.stringify(value,null,2)+'\n',{flag:'wx'});
  if(fs.readFileSync(config,'utf8')!==original)throw Error('Configuration changed during setup. Preserved both versions.');
  fs.renameSync(temp,config);
  console.log(JSON.stringify({backup}));
}
console.log(JSON.stringify({ready:true,defaultProvider:routing.defaultProvider,configured:Boolean(prior||apply),changed:!prior&&apply}));
