import { randomUUID } from 'node:crypto';
import { id, text, requireCondition } from './contracts.js';
import { digest } from './packet.js';
import type { QuotaDecision } from './quota.js';
import type { ToolStore } from './tool-store.js';

export const HANDOFF_QUESTION_MS = 30_000;
export interface HandoffConsentRecord {
  taskId: string; conversationId: string; requestId: string; title: string; recoveryAt: number;
  createdAt: number; deadlineAt: number; settledAt: number | null;
  phase: 'waiting' | 'approved' | 'declined' | 'unavailable' | 'interrupted';
  reason: string;
  confirmationVersion?: 2;
  provider?: 'harness' | 'antigravity';
  geminiAvailable?: boolean;
  lockedProvider?: 'harness' | 'antigravity';
  displayedAt?: number; visibleMs?: number; transport?: 'windows-desktop';
}
export type HandoffAnswer = 'handoff' | 'gemini' | 'decline' | 'timeout' | 'cancelled' | 'unavailable';
export type HandoffPromptResult = HandoffAnswer | { answer: HandoffAnswer; displayedAt: number; visibleMs: number; transport: 'windows-desktop' };
export type HandoffPrompt = (offer: HandoffConsentRecord, signal?: AbortSignal) => Promise<HandoffPromptResult>;
export class HandoffConsent {
  constructor(private readonly store: ToolStore, private readonly quota: () => QuotaDecision, private readonly now = Date.now) {}
  private key(taskId: string, conversationId: string): string { return digest({ taskId, conversationId }); }
  current(taskId: string, conversationId: string): HandoffConsentRecord | null {
    const record = this.store.get<HandoffConsentRecord>('handoff-consent', this.key(taskId, conversationId));
    const recovery = this.store.get<{ at: number }>('consent-recovery', 'codex')?.at ?? 0;
    // Approval belongs to this task and original chat, not to a fluctuating account-wide quota episode.
    // Refusals may be rearmed by a genuine recovery; an approved transfer must not lose its authorization.
    return record && (record.phase === 'approved' || record.phase === 'waiting' || record.recoveryAt === recovery) ? record : null;
  }
  status(taskId: string, conversationId: string, reconsider = false) {
    const quota = this.quota(), record = this.current(taskId, conversationId);
    const approved = record?.phase === 'approved';
    const choseGpt = record?.phase === 'declined' && record.reason === 'user-selected-continue-gpt';
    const required = quota.state === 'ready' && !quota.allowWork && !approved && (!choseGpt || reconsider);
    const allowed = quota.state === 'ready' && (approved || quota.allowWork && !record);
    const continueGpt = choseGpt && quota.state === 'ready' && quota.remaining !== null
      && quota.remaining.short > 0 && quota.remaining.long > 0;
    return { required, approved, allowed, continueGpt, record, quotaState: quota.state,
      reserveBypassed: allowed && approved && !quota.allowHandoff,
      nextAction: quota.state !== 'ready' ? 'refresh-native-quota'
      : allowed ? 'continue-authorized-handoff' : choseGpt ? (continueGpt ? 'continue-gpt-work' : 'wait-quota')
        : record?.phase === 'declined' ? 'handoff-declined'
        : record?.phase === 'waiting' ? 'await-existing-question' : required ? 'ask-handoff-confirmation' : 'preserve-progress-and-wait' };
  }
  assertAllowed(taskId: string, conversationId: string): void {
    const status = this.status(taskId, conversationId);
    if (status.record) requireCondition(status.quotaState === 'ready', 'QUOTA_NOT_READY',
      '确认记录已保留；需要新鲜且原生账户允许使用的额度记录，不能把额度未知、过期或账户受限当作未确认。');
    if (status.required || status.record) requireCondition(status.allowed, 'HANDOFF_CONFIRMATION_REQUIRED',
      '先调用handoff_confirm；用户拒绝、问题待答或询问故障时不能打包、创建聊天或派发。');
  }
  assertDispatchAllowed(taskId: string, conversationId: string): void {
    requireCondition(this.quota().state === 'ready', 'QUOTA_NOT_READY',
      '派发前需要新鲜且原生账户允许使用的额度记录；已保存的同意无需重新确认。');
    this.assertAllowed(taskId, conversationId);
  }
  async confirm(task: { taskId: string; conversationId: string; title: string; reconsider?: boolean; geminiAvailable?: boolean; lockedProvider?: 'harness' | 'antigravity' }, prompt?: HandoffPrompt, signal?: AbortSignal) {
    const taskId = id(task.taskId), conversationId = id(task.conversationId), title = text(task.title, '转交任务标题', 200);
    const before = this.status(taskId, conversationId, task.reconsider);
    if (!before.required) return before;
    const proposed: HandoffConsentRecord = { taskId, conversationId, title, requestId: randomUUID(),
      ...(task.geminiAvailable ? { geminiAvailable: true } : {}),
      ...(task.lockedProvider ? { lockedProvider: task.lockedProvider } : {}),
      recoveryAt: this.store.get<{ at: number }>('consent-recovery', 'codex')?.at ?? 0,
      createdAt: this.now(), deadlineAt: this.now() + HANDOFF_QUESTION_MS, settledAt: null, phase: 'waiting', reason: 'question-pending', confirmationVersion: 2 };
    const key = this.key(taskId, conversationId);
    const owned = this.store.updateConsent(key, previous => previous && !(previous.confirmationVersion === undefined && previous.reason === 'user-declined-or-cancelled') && (previous.phase === 'waiting' || previous.recoveryAt === proposed.recoveryAt)
      && (!task.reconsider || previous.phase === 'waiting' || previous.phase === 'approved') ? previous : proposed);
    if (owned.requestId !== proposed.requestId) return this.status(taskId, conversationId);
    let result: HandoffPromptResult;
    try { result = signal?.aborted ? 'cancelled' : prompt ? await prompt(owned, signal) : 'unavailable'; }
    catch { result = 'unavailable'; }
    const answer = typeof result === 'string' ? result : result.answer;
    this.store.updateConsent(key, previous => {
      if (!previous || previous.requestId !== owned.requestId || previous.phase !== 'waiting') return previous ?? owned;
      const interrupted = signal?.aborted;
      const automatic = answer === 'timeout' && this.now() >= owned.deadlineAt;
      const selected = automatic ? owned.lockedProvider ?? 'harness' : answer === 'gemini' ? 'antigravity' : 'harness';
      const valid = (!owned.lockedProvider || selected === owned.lockedProvider)
        && (selected !== 'antigravity' || owned.geminiAvailable);
      const phase = interrupted ? 'interrupted' : valid && (answer === 'handoff' || answer === 'gemini' || automatic) ? 'approved'
        : answer === 'decline' || answer === 'cancelled' ? 'declined' : 'unavailable';
      return { ...previous, ...(phase === 'approved' ? { provider: selected } : {}), recoveryAt: this.store.get<{ at: number }>('consent-recovery', 'codex')?.at ?? 0,
        ...(typeof result === 'string' ? {} : {displayedAt:result.displayedAt,visibleMs:result.visibleMs,transport:result.transport}), phase, settledAt: this.now(), reason: interrupted ? 'origin-interrupted'
        : phase === 'unavailable' ? 'question-unavailable-no-default'
        : answer === 'gemini' ? 'user-selected-gemini'
        : automatic ? 'unanswered-30s-default-handoff' : answer === 'handoff' ? 'user-selected-handoff'
          : answer === 'decline' ? 'user-selected-continue-gpt'
            : answer === 'cancelled' ? 'user-cancelled-question' : 'question-unavailable-no-default' };
    });
    return this.status(taskId, conversationId);
  }
}
