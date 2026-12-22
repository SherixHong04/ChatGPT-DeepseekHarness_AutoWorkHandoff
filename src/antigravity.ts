import { DatabaseSync } from 'node:sqlite';
import type { ManagedAttempt } from './managed-worker.js';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync, renameSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { HandoffError, requireCondition } from './contracts.js';
import { checkedRoot, digest, fingerprint, pathKey, resourcePath, verifyResources } from './packet.js';
import { atomicChatJson, readChatJson, validateChatBinding, validateChatOperation } from './harness-chats.js';
import type { ChatBinding, ChatOperation, ChatPolicy, ChatPort, ChatState } from './harness-chats.js';
import type { RunRequest, RunState } from './managed-session.js';

type Paths = Pick<ChatPolicy,'workspaceRoot'|'queueRoot'>;
type Host = Paths & {server:string;runtime:string};
export const protocol = 'work-handoff-antigravity-v2';
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const file = (p:Paths,key:string) => resourcePath(p.queueRoot,key+'.json',false);
function load<T>(p:Paths,key:string): T|null {
  const name=file(p,key);
  return existsSync(name) ? readChatJson(name) as T : null;
}
interface Ticket {
  commandId:string; binding:ChatBinding; signature:string; nonce:string; expiresAt:number;
  noteHash:string; previous:number; nativeId:string|null;
}
interface Session extends RunState {
  commandId:string; signature:string; nativeId:string; model:string; inputHash:string;
}
export function geminiReady(p?:Paths):boolean {
  if(!p)return false;
  try {
    const ready=load<{protocol:string;workspaceRoot:string;at:number;pid:number}>(p,'ready');
    if(!ready || !Number.isSafeInteger(ready.at) || ready.protocol!==protocol || ready.workspaceRoot!==p.workspaceRoot ||
       Date.now()-ready.at<0 || Date.now()-ready.at>12000 || !(ready.pid>0))return false;
    process.kill(ready.pid,0);
    return true;
  } catch { return false; }
}
function valid(p:Paths,b:ChatBinding) {
  validateChatBinding(b);
  requireCondition(pathKey(b.workspaceRoot)===pathKey(checkedRoot(p.workspaceRoot)) && b.phase!=='archived',
    'CHAT_WORKSPACE_MISMATCH','拒绝跨工作区或已归档的 Gemini 任务。');
}
function session(p:Paths,b:ChatBinding) {
  valid(p,b);
  const s=load<Session>(p,b.sessionId);
  requireCondition(!s || s.chat.sessionId===b.sessionId && uuid.test(s.nativeId) && s.sequence===s.chat.sequence,
    'RUN_REPLY_MISMATCH','Gemini 回执归属不符。');
  return s;
}
function initial(b:ChatBinding):ChatState {
  return {sessionId:b.sessionId,workspaceId:'work-handoff/inbox',title:b.title,sequence:0,active:false,archived:false};
}
function noteName(nonce:string){return 'work-handoff-'+nonce+'.txt';}
function instruction(p:Paths,t:Ticket) {
  const note=resourcePath(p.workspaceRoot,t.commandId+'/'+noteName(t.nonce),false);
  return '[Work Handoff '+t.nonce+'] 请先读取任务单 '+note+' ，仅在任务单所在副本目录内完成任务。不要改动任务单或其他目录。';
}
export class Antigravity implements ChatPort {
  constructor(private readonly p:ChatPolicy){}
  async call(value:ChatOperation) {
    const op=validateChatOperation(value);
    if(op.kind==='archive')throw new HandoffError('ANTIGRAVITY_ARCHIVE_MANUAL','请在 Antigravity 手动归档该聊天。');
    requireCondition(geminiReady(this.p),'ANTIGRAVITY_OFFLINE','Antigravity 工作交接插件未就绪，不转送其他模型。');
    const s=session(this.p,op.binding);
    return s ? {...s.chat,nativeConversationId:s.nativeId,model:s.model} : initial(op.binding);
  }
}
export async function geminiPort(p:ChatPolicy,input:RunRequest):Promise<RunState>{
  const {binding:b,commandId:id}=input;
  requireCondition(geminiReady(p),'ANTIGRAVITY_OFFLINE','Antigravity 插件离线，请保留原任务。');
  requireCondition(uuid.test(id) && pathKey(checkedRoot(input.directory))===pathKey(resourcePath(p.workspaceRoot,id)),
    'RUN_DIRECTORY_MISMATCH','必须使用本命令的专用副本。');
  const signature=digest({...input,kind:'start'});
  const old=session(p,b);
  if(input.kind==='start' && old?.commandId!==id) {
    requireCondition(b.phase==='ready' && (!old || !old.chat.active && old.turnReason==='completed'),
      'CHAT_STILL_ACTIVE','Gemini 会话未就绪，请保留现场。');
    verifyResources(input.directory,input.inputs);
    const nonce=randomUUID(), name=noteName(nonce);
    const ticket=file(p,'request-'+id);
    requireCondition(!existsSync(ticket) && !existsSync(file(p,'claim-'+id)), 'RUN_ALREADY_SENT','命令已登记，请查询原回执。');
    writeFileSync(resourcePath(input.directory,name,false),input.prompt+'\n',{flag:'wx'});
    const t:Ticket={binding:b,commandId:id,signature,nonce,expiresAt:Date.now()+15000,
      previous:old?.sequence??0,nativeId:old?.nativeId??null,noteHash:fingerprint(input.directory,name).sha256};
    // Only metadata crosses the queue. No file contents or user instructions in process arguments.
    const tmp=file(p,'stage-'+nonce);
    atomicChatJson(tmp,t);
    renameSync(tmp,ticket);
    const until=Date.now()+25000;
    while(Date.now()<until) {
      if(session(p,b)?.commandId===id)break;
      const result=load<{ok:boolean;code?:string}>(p,'sent-'+id);
      if(result && !result.ok)throw new HandoffError(result.code??'GEMINI_RECEIPT_UNKNOWN','Gemini 未确认接收，保留现场，不重发。');
      await delay(200);
    }
  }
  const s=session(p,b);
  requireCondition(s && s.commandId===id && s.signature===signature,'GEMINI_RECEIPT_UNKNOWN','未核实 Gemini 原生接收，请对账，不重发。');
  return s;
}
// The sidecar never treats a loose request file as authority to create a conversation.
function verifyDispatch(p:Host,t:Ticket) {
  const {taskId,conversationId}=t.binding;
  const db=new DatabaseSync(resourcePath(checkedRoot(p.runtime),'tool-records.sqlite'),{readOnly:true,allowExtension:false});
  try {
    function record<T>(kind:string,key:string):T{
      const r=db.prepare('SELECT payload,signature FROM records WHERE kind=? AND name=?').get(kind,key);
      requireCondition(r,'GEMINI_MISSING_RECORD','缺少派发记录。');
      const data=JSON.parse(String(r.payload));
      requireCondition(digest(data)===r.signature,'GEMINI_RECORD_CHANGED','交接登记已变化。');
      return data;
    }
    const attempt=record<ManagedAttempt>('managed',t.commandId);
    const choice=record<{phase:string;provider:string;reason:string}>('handoff-consent',digest({taskId,conversationId}));
    const req=attempt.request;
    requireCondition(choice.phase==='approved' && choice.provider==='antigravity' && choice.reason==='user-selected-gemini'
      && digest(record('worker',taskId))===digest({taskId,conversationId,provider:'antigravity'})
      && attempt.phase==='sending' && req?.commandId===t.commandId && digest(req)===t.signature
      && digest(req.binding)===digest(t.binding) && digest(record('chat',taskId))===digest(t.binding)
      && req.directory===resourcePath(p.workspaceRoot,t.commandId),
      'GEMINI_CONSENT_MISMATCH','必须有当前任务选择 Gemini 的批准记录。');
    verifyResources(req.directory,req.inputs);
    requireCondition(readFileSync(resourcePath(req.directory,noteName(t.nonce)),'utf8')===req.prompt+'\n',
      'GEMINI_NOTE_CHANGED','任务单与登记不符。');
  } finally { db.close(); }
  const ledger=new DatabaseSync(resourcePath(p.runtime,'tasks.sqlite'),{readOnly:true,allowExtension:false});
  try {
    const row=ledger.prepare(`SELECT t.payload AS task,p.payload AS packet FROM commands c
      JOIN tasks t ON c.task_id=t.id
      JOIN packets p ON p.task_id=t.id AND p.version=json_extract(t.payload,'$.packetVersion')
      WHERE c.id=? AND t.id=? AND c.status='sent' AND p.version=json_extract(c.payload,'$.packetVersion')`).get(t.commandId,taskId);
    requireCondition(row,'GEMINI_MISSING_COMMAND','命令与当前任务不匹配。');
    const task=JSON.parse(String(row.task)),packet=JSON.parse(String(row.packet));
    requireCondition(task.control==='open' && task.stage!=='completed' && packet.conversationId===conversationId
      && (packet.deadlineAt===null || Date.now()<packet.deadlineAt),'TASK_NOT_OPEN','暂停、终止或到期的任务不能派发。');
  } finally { ledger.close(); }
}
export async function consume(p:Host,id:string,invoke=async(args:string[])=>{
  const r=await promisify(execFile)(p.server,['agentapi',...args],{windowsHide:true,shell:false,maxBuffer:65536});
  return r.stdout;
}){
  requireCondition(uuid.test(id),'INVALID_ID','指令编号不合法。');
  const source=file(p,'request-'+id), claim=file(p,'claim-'+id);
  if(existsSync(claim)||!existsSync(source))return;
  // Only one process can rename this source. A crash after the claim cannot re-send the command.
  renameSync(source,claim);
  try {
    const t=readChatJson(claim) as Ticket;
    requireCondition(t.commandId===id && uuid.test(t.nonce) && t.expiresAt>=Date.now() && t.expiresAt<=Date.now()+15000
      && t.binding.phase==='ready','GEMINI_TICKET_INVALID','无效或已过期的请求。');
    const prev=session(p,t.binding);
    requireCondition((prev?.sequence??0)===t.previous && (prev?.nativeId??null)===t.nativeId && !prev?.chat.active &&
      (!prev || prev.turnReason==='completed'),'CHAT_CHANGED','会话已变化。');
    requireCondition(fingerprint(p.workspaceRoot,id+'/'+noteName(t.nonce)).sha256===t.noteHash,'GEMINI_NOTE_CHANGED','任务单已变化。');
    verifyDispatch(p,t);
    requireCondition(t.expiresAt>=Date.now(),'GEMINI_TICKET_EXPIRED','已错过派发窗口，不自动补发。');
    atomicChatJson(file(p,'pending-'+t.nonce),t);
    const args=t.nativeId ? ['send-message','--as-user','--model=pro',t.nativeId] :
      ['new-conversation','--model=pro','--title='+t.binding.title];
    await invoke([...args,instruction(p,t)]);
    // Only the hook identifies the conversation. AgentAPI may echo the prompt nonce first.
    atomicChatJson(file(p,'sent-'+id),{ok:true,at:Date.now()});
  } catch(e) {
    atomicChatJson(file(p,'sent-'+id),{ok:false,at:Date.now(),code:e instanceof HandoffError?e.code:'AGENTAPI_ERROR'});
  }
}
export function serve(p:Host){
  checkedRoot(p.workspaceRoot);checkedRoot(p.queueRoot);
  requireCondition(existsSync(p.server),'ANTIGRAVITY_MISSING','未找到 Antigravity 桌面端。');
  function tick(){
    atomicChatJson(file(p,'ready'),{protocol,workspaceRoot:p.workspaceRoot,at:Date.now(),pid:process.pid});
    for(const entry of readdirSync(p.queueRoot)){
      const id=/^request-([a-f0-9-]{36})\.json$/i.exec(entry)?.[1];
      if(id && uuid.test(id)) void consume(p,id).catch(()=>{ /* uncertain claims are never retried */ });
    }
  }
  tick(); return setInterval(tick,2500);
}
interface Event {
  conversationId:string; rootConversationId?:string; hookEventName:string; modelName?:string;
  lastUserInput?:string; fullyIdle?:boolean; terminationReason?:string;
}
export function observeEvent(p:Paths,e:Event){
  const nativeId=e.conversationId;
  if(!uuid.test(nativeId) || e.rootConversationId && e.rootConversationId!==nativeId ||
     !['PreInvocation','Stop'].includes(e.hookEventName))return;
  const input=e.lastUserInput??'', nonce=/^\[Work Handoff ([a-f0-9-]{36})\]/i.exec(input)?.[1];
  const bound=load<ChatBinding>(p,'bound-'+nativeId);
  const ticket=nonce && uuid.test(nonce) ? load<Ticket>(p,'pending-'+nonce) : null;
  const b=bound??ticket?.binding;
  if(!b)return;
  let s=session(p,b);
  if(s && s.nativeId!==nativeId)return;
  if(ticket && ticket.binding.sessionId===b.sessionId && ticket.commandId!==s?.commandId &&
     ticket.previous===(s?.sequence??0) && ticket.nativeId===(s?.nativeId??null) && input===instruction(p,ticket)){
    if(e.hookEventName!=='PreInvocation')return;
    if(!bound)atomicChatJson(file(p,'bound-'+nativeId),b);
    s={chat:initial(b),commandId:ticket.commandId,signature:ticket.signature,nativeId,phase:'accepted',acceptedAt:Date.now(),
       sequence:ticket.previous,turnReason:null,messages:[],inputHash:digest(input),model:''};
  }
  if(!s)return;
  s.chat.sequence=++s.sequence;
  if(input && digest(input)!==s.inputHash){
    s.messages.push({role:'user',seq:s.sequence,text:input});s.inputHash=digest(input);
  }
  s.model=e.modelName??s.model;
  s.chat.active=e.hookEventName!=='Stop'||e.fullyIdle!==true;
  s.turnReason=s.phase!=='accepted'?'HISTORY_TOO_LARGE':s.chat.active ? null : !/gemini/i.test(s.model) ? 'MODEL_UNCONFIRMED' :
    e.terminationReason==='NO_TOOL_CALL'?'completed':e.terminationReason??'UNKNOWN';
  if(Buffer.byteLength(JSON.stringify(s))>250000){
    s.messages=[];s.phase='unknown';s.turnReason='HISTORY_TOO_LARGE';
  }
  atomicChatJson(file(p,b.sessionId),s);
}
