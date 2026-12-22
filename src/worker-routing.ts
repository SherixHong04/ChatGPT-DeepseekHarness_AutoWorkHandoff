import path from 'node:path';
import { existsSync } from 'node:fs';
import { id, record, requireCondition, text } from './contracts.js';
import { checkedRoot, resourcePath } from './packet.js';
import type { ToolStore } from './tool-store.js';
import { geminiReady } from './antigravity.js';
import { chatPolicy } from './harness-chats.js';
import type { ChatPolicy } from './harness-chats.js';

export type WorkerProvider = 'harness' | 'kimi' | 'antigravity';
export interface WorkerRouting { defaultProvider: 'harness' | 'kimi'; antigravity?: { chatManagement: ChatPolicy }; kimi?: { endpointHandleFile: string; chatManagement: ChatPolicy } }
export interface WorkerAssignment { taskId: string; conversationId: string; provider: WorkerProvider }
export function workerRouting(value: unknown): WorkerRouting {
  const r = record(value, ['defaultProvider', 'kimi', 'antigravity'], '接手端配置');
  requireCondition(r.defaultProvider === 'harness' || r.defaultProvider === 'kimi', 'INVALID_WORKER_PROVIDER', '只支持Harness或Kimi。');
  let kimi: WorkerRouting['kimi'];
  if (r.kimi !== undefined) {
    const k = record(r.kimi, ['endpointHandleFile', 'chatManagement'], 'Kimi本机连接配置'), name = text(k.endpointHandleFile, 'Kimi连接文件', 4096);
    requireCondition(path.isAbsolute(name), 'ABSOLUTE_PATH_REQUIRED', '本机连接文件须为绝对路径。');
    kimi = { endpointHandleFile: resourcePath(checkedRoot(path.dirname(name)), path.basename(name), false), chatManagement: chatPolicy(k.chatManagement) };
  }
  requireCondition(r.defaultProvider !== 'kimi' || kimi, 'KIMI_NOT_CONFIGURED', 'Kimi默认接手需要登记本机连接位置。');
  const ag = r.antigravity === undefined ? undefined : record(r.antigravity, ['chatManagement'], 'Antigravity 配置');
  return { defaultProvider: r.defaultProvider, ...(kimi ? { kimi } : {}),
    ...(ag ? { antigravity: { chatManagement: chatPolicy(ag.chatManagement) } } : {}) };
}
export function assignment(store: ToolStore, taskId: string, conversationId: string): WorkerAssignment {
  const saved = store.get<WorkerAssignment>('worker', id(taskId));
  requireCondition(!saved || saved.conversationId === conversationId, 'WRONG_CONVERSATION', '接手端绑定属于其他原对话。');
  // Historical tasks always retain their original Harness worker even when the new default changes.
  return saved ?? { taskId, conversationId, provider: 'harness' };
}
export function workerReadiness(routing?: WorkerRouting) {
  const selected = routing?.defaultProvider ?? 'harness';
  return { defaultProvider: selected, automaticFallback: false,
    antigravity: { configured: Boolean(routing?.antigravity), ready: geminiReady(routing?.antigravity?.chatManagement),
      protocol: 'antigravity-desktop-sidecar', manualArchive: true },
    kimi: { configured: routing?.kimi !== undefined, connectionFilePresent: Boolean(routing?.kimi && existsSync(routing.kimi.endpointHandleFile)),
      protocol: 'kimi-daimon-local-control', actualDispatchVerified: false } };
}
