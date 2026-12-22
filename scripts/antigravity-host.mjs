import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const config=file=>JSON.parse(fs.readFileSync(file,'utf8'));
export async function observe(file){
  const chunks=[];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const event=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if(!event.conversationId || event.rootConversationId && event.rootConversationId!==event.conversationId) return;
  const cfg=config(file);
  if(!/^[a-f0-9-]{36}$/i.test(event.conversationId)) return;
  if(!fs.existsSync(path.join(cfg.queueRoot,'bound-'+event.conversationId+'.json')) &&
     !String(event.lastUserInput??'').startsWith('[Work Handoff ')) return;
  const {observeEvent}=await import('../dist/src/antigravity.js');
  observeEvent(cfg,event);
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url && process.argv[2]==='serve'){
  const cfg=config(process.argv[3]);
  const run=async()=>{
    const {serve}=await import('../dist/src/antigravity.js');
    await serve(cfg);
  };
  if(fs.existsSync(new URL('../dist/src/antigravity.js',import.meta.url))) await run();
  else {
    fs.writeFileSync(path.join(cfg.queueRoot,'loaded.json'),JSON.stringify({pid:process.pid,loadedAt:Date.now()}));
    const timer=setInterval(async()=>{if(fs.existsSync(new URL('../dist/src/antigravity.js',import.meta.url))){clearInterval(timer);await run()}},3000);
  }
}
