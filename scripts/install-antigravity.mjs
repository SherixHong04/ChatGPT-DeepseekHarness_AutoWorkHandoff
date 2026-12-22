import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const plugin=path.join(os.homedir(),'.gemini/config/plugins/work-handoff');
const runtime=path.join(root,'.local/runtime');
const workspaceRoot=path.join(runtime,'gemini-copies'), queueRoot=path.join(runtime,'gemini-state');
const server=path.join(process.env.LOCALAPPDATA,'Programs/antigravity/resources/bin/language_server.exe');
if(!fs.existsSync(server)) throw Error('Antigravity desktop not found');
if(fs.existsSync(plugin)) throw Error('Plugin already exists; refusing to overwrite');
for(const folder of [workspaceRoot,queueRoot]) fs.mkdirSync(folder,{recursive:true});
const entry=path.join(root,'scripts/antigravity-host.mjs');
const cfg={server,workspaceRoot,queueRoot,runtime};
const write=(file,data)=>fs.writeFileSync(file,JSON.stringify(data,null,2)+'\n',{flag:'wx'});
const staging=fs.mkdtempSync(path.join(runtime,'install-gemini-'));
fs.mkdirSync(path.join(staging,'sidecars/inbox'),{recursive:true});
write(path.join(staging,'sidecars/inbox/sidecar.json'),{
  display_name:'GPT 交接 · Gemini',description:'接收已选择 Gemini 的交接任务，使用专用副本目录。',command:process.execPath,
  args:[entry,'serve',path.join(plugin,'bridge.json')],restart_policy:'on-failure',
  agent_permissions:{workspace_uris:[pathToFileURL(workspaceRoot).href]}
});
write(path.join(staging,'bridge.json'),cfg);
fs.writeFileSync(path.join(staging,'observe.mjs'),"import {observe} from "+JSON.stringify(pathToFileURL(entry).href)+";\nawait observe(new URL('./bridge.json',import.meta.url));\n",{flag:'wx'});
const handler=[{type:'command',command:'node ./observe.mjs'}];
write(path.join(staging,'hooks.json'),{'work-handoff-observe':{PreInvocation:handler,Stop:handler}});
write(path.join(staging,'plugin.json'),{name:'work-handoff',version:'0.1.0',description:'GPT 工作交接 · Gemini。只记录本插件登记的交接对话进度。'});
fs.cpSync(staging,plugin,{recursive:true,force:false,errorOnExist:true});
console.log(JSON.stringify({plugin,workspaceRoot,queueRoot}));
