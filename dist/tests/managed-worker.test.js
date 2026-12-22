import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { TaskTools } from '../src/task-tools.js';
import { fixture, baseTime, errorCode } from './helpers.js';
import { defaultQuotaPolicy } from '../src/quota.js';
async function setup(t, autoContext = false) {
    const f = fixture(t), queue = path.join(f.root, 'queue'), shared = path.join(f.root, 'shared');
    mkdirSync(queue);
    mkdirSync(shared);
    const endpoint = path.join(f.root, 'endpoint.json'), config = path.join(f.root, 'tools.json');
    writeFileSync(endpoint, JSON.stringify({ launcher: path.join(f.root, 'dsh.cmd'), profile: 'work-handoff-fixture', provider: 'deepseek-account', model: 'test' }));
    if (autoContext)
        mkdirSync(path.join(f.root, 'contexts'));
    writeFileSync(config, JSON.stringify({ schemaVersion: 1, db: f.db, store: path.join(f.root, 'tools.sqlite'), workRoot: f.workRoot,
        endpointFile: endpoint, resourceRoots: [f.resources], quotaPolicy: defaultQuotaPolicy,
        ...(autoContext ? { taskContext: { root: path.join(f.root, 'contexts') } } : {}),
        chatManagement: { queueRoot: queue, workspaceRoot: shared, enabledAt: baseTime } }));
    let active = false, seq = 5, sends = 0, lost = false, changing = false, archived = false;
    const chat = (sessionId) => ({ sessionId, workspaceId: 'test-ws', title: 'task', sequence: seq, active, archived });
    const port = async (_policy, input) => {
        if (input.kind === 'start') {
            sends++;
            active = true;
            if (lost)
                throw Error('owned lost acknowledgement');
            writeFileSync(path.join(input.directory, 'input.txt'), 'fixture worker result\n');
        }
        const observed = seq;
        if (changing)
            seq++;
        return { chat: { ...chat(input.binding.sessionId), sequence: observed }, phase: 'accepted', acceptedAt: baseTime,
            sequence: observed, turnReason: active ? null : 'completed', messages: [{ role: 'user', seq: observed, text: 'Latest real task requirement fixture' }] };
    };
    const tools = new TaskTools(config, { clock: () => baseTime, managedPort: port, chatPort: { async call(op) { if (op.kind === 'archive')
                archived = true; return chat(op.binding.sessionId); } } });
    f.onCleanup(() => tools.close());
    const ctx = { taskId: 'task-a', conversationId: 'original-chat' }, revision = () => f.ledger.getTask('task-a').revision;
    const call = (name, args = {}) => tools.call(name, { ...ctx, ...args });
    await tools.call('handoff_publish', { input: { ...f.input(), deadlineAt: null }, revision: null });
    await call('handoff_chat_prepare');
    await tools.call('handoff_record_quota', { observedAt: baseTime, usage: { ordinaryUsageAllowed: true, rateLimitsByLimitId: { codex: {
                    spendControlReached: false, primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: baseTime / 1000 + 3600 }, secondary: { usedPercent: 10, windowDurationMins: 10080, resetsAt: baseTime / 1000 + 604800 }
                } } } });
    const command = f.enqueue(), args = { commandId: command.id, conversationId: 'original-chat', plan: { outputs: ['input.txt'], deletions: [] } };
    return { ...f, tools, call, command, args, revision, sends: () => sends, lost: () => { lost = true; },
        idle: () => { active = false; seq++; }, change: () => { seq++; }, changing: () => { changing = true; } };
}
test('preparation resource conflict is inspectable and never sends or redispatches', async (t) => {
    const f = await setup(t);
    writeFileSync(path.join(f.resources, 'input.txt'), 'live fact changed after publication');
    await assert.rejects(f.tools.call('handoff_dispatch', f.args), errorCode('RESOURCE_CHANGED'));
    assert.equal(f.sends(), 0);
    const inspected = await f.tools.call('handoff_managed_inspect', { commandId: f.command.id, conversationId: 'original-chat' });
    assert.equal(inspected.attempt.phase, 'preparation_failed');
    assert.equal(inspected.preparation.executionStarted, false);
    assert.equal(inspected.preparation.redispatchAllowed, false);
    assert.equal(inspected.run, null);
    assert.match(inspected.preparation.reason, /资源已改变/);
    await assert.rejects(f.tools.call('handoff_managed_collect', { commandId: f.command.id, conversationId: 'original-chat' }), errorCode('MANAGED_PREPARATION_INCOMPLETE'));
    assert.equal((await f.tools.call('handoff_dispatch', f.args)).started, false);
    assert.equal(f.sends(), 0);
});
test('formal managed tools dispatch once, wait while active, collect stable files and preserve original until commit', async (t) => {
    const f = await setup(t);
    assert.equal((await f.tools.call('handoff_dispatch', f.args)).started, true);
    assert.equal((await f.tools.call('handoff_dispatch', f.args)).started, false);
    assert.equal(f.sends(), 1);
    await assert.rejects(f.tools.call('handoff_managed_collect', { commandId: f.command.id, conversationId: 'original-chat' }), errorCode('HARNESS_STILL_WORKING'));
    f.idle();
    const result = await f.tools.call('handoff_managed_collect', { commandId: f.command.id, conversationId: 'original-chat' });
    assert.equal(result.command.status, 'succeeded');
    assert.equal(readFileSync(path.join(f.resources, 'input.txt'), 'utf8'), 'only designated task content\n');
    await f.call('handoff_review', { revision: f.revision(), resultId: result.command.resultId, snapshotId: result.snapshot.id, decision: 'accept', reason: 'fixture file inspected' });
    const commit = await f.tools.call('handoff_prepare_commit', { conversationId: 'original-chat', revision: f.revision(), snapshotId: result.snapshot.id });
    f.change();
    await assert.rejects(f.tools.call('handoff_apply_commit', { conversationId: 'original-chat', commitId: commit.id }), errorCode('CHAT_CHANGED_AFTER_REVIEW'));
    assert.equal(readFileSync(path.join(f.resources, 'input.txt'), 'utf8'), 'only designated task content\n');
});
test('confirmed 17 to 9 to 1 percent transfer prepares files and chat and dispatches once', async (t) => {
    const f = await setup(t, true), ctx = { taskId: 'approved-task', conversationId: 'original-chat' };
    const quota = async (remaining, allowed = true) => f.tools.call('handoff_record_quota', { observedAt: baseTime, usage: { ordinaryUsageAllowed: allowed,
            rateLimits: { spendControlReached: false, primary: { usedPercent: 100 - remaining, windowDurationMins: 300, resetsAt: baseTime / 1000 + 3600 },
                secondary: { usedPercent: 18, windowDurationMins: 10080, resetsAt: baseTime / 1000 + 604800 } } } });
    await quota(17);
    let prompts = 0;
    await f.tools.call('handoff_confirm', { ...ctx, title: 'Known fixture task' }, { prompt: async () => { prompts++; return 'handoff'; } });
    await quota(9);
    const prepared = await f.tools.call('handoff_prepare_context', { ...ctx, projectRoot: f.resources, files: ['input.txt'], summary: 'Fixture only' });
    assert.equal(prepared.state, 'ready');
    await f.tools.call('handoff_publish', { input: { ...f.input(ctx.taskId), deadlineAt: null }, revision: null });
    await f.tools.call('handoff_chat_prepare', ctx);
    assert.equal((await f.tools.call('handoff_next', ctx)).action, 'harness_handoff');
    const request = { idempotencyKey: 'confirmed-drop-once', packetVersion: 1, side: 'harness', kind: 'execute', instructions: 'Fixture only' };
    const command = await f.tools.call('handoff_enqueue', { ...ctx, revision: f.ledger.getTask(ctx.taskId).revision, request });
    const args = { commandId: command.id, conversationId: ctx.conversationId, plan: { outputs: ['input.txt'], deletions: [] } };
    await quota(1, false);
    await assert.rejects(f.tools.call('handoff_dispatch', args), errorCode('QUOTA_NOT_READY'));
    assert.equal(f.sends(), 0);
    await quota(1);
    assert.equal((await f.tools.call('handoff_dispatch', args)).started, true);
    await quota(0, false);
    assert.equal((await f.tools.call('handoff_dispatch', args)).started, false);
    assert.equal(f.sends(), 1);
    assert.equal(prompts, 1);
    assert.equal(readFileSync(path.join(f.resources, 'input.txt'), 'utf8'), 'only designated task content\n');
});
test('an approved handoff cannot start a task that was subsequently paused or cancelled', async (t) => {
    for (const operation of ['pause', 'cancel']) {
        const f = await setup(t);
        await f.tools.call('handoff_record_quota', { observedAt: baseTime, usage: { ordinaryUsageAllowed: true, rateLimits: { spendControlReached: false,
                    primary: { usedPercent: 91, windowDurationMins: 300, resetsAt: baseTime / 1000 + 3600 },
                    secondary: { usedPercent: 10, windowDurationMins: 10080, resetsAt: baseTime / 1000 + 604800 } } } });
        await f.tools.call('handoff_confirm', { taskId: 'task-a', conversationId: 'original-chat', title: 'Known fixture task' }, { prompt: async () => 'handoff' });
        await f.call('handoff_control', { revision: f.revision(), operation, idempotencyKey: 'confirmed-' + operation });
        await assert.rejects(f.tools.call('handoff_dispatch', f.args), errorCode('TASK_NOT_OPEN'));
        assert.equal(f.sends(), 0);
    }
});
test('uncertain desktop acceptance never sends a second prompt, including after reopening task tools', async (t) => {
    const f = await setup(t);
    f.lost();
    await assert.rejects(f.tools.call('handoff_dispatch', f.args));
    assert.equal(f.ledger.getCommand(f.command.id).status, 'unknown');
    assert.equal((await f.tools.call('handoff_dispatch', f.args)).started, false);
    assert.equal(f.sends(), 1);
    const reopened = new TaskTools(f.tools.configFile, { clock: () => baseTime, managedPort: async () => { throw Error('Reopened client must never send'); } });
    try {
        assert.equal((await reopened.call('handoff_dispatch', f.args)).started, false);
    }
    finally {
        reopened.close();
    }
    assert.equal(f.sends(), 1);
});
test('user continuation during collection prevents publishing a terminal result', async (t) => {
    const f = await setup(t);
    await f.tools.call('handoff_dispatch', f.args);
    f.idle();
    f.changing();
    await assert.rejects(f.tools.call('handoff_managed_collect', { commandId: f.command.id, conversationId: 'original-chat' }), errorCode('CHAT_CHANGED_DURING_COLLECTION'));
    assert.equal(f.ledger.getCommand(f.command.id).status, 'running');
    assert.equal(f.ledger.getCommand(f.command.id).resultId, null);
});
test('stable result becomes unreviewable if user continues before acceptance', async (t) => {
    const f = await setup(t);
    await f.tools.call('handoff_dispatch', f.args);
    f.idle();
    const result = await f.tools.call('handoff_managed_collect', { commandId: f.command.id, conversationId: 'original-chat' });
    f.change();
    await assert.rejects(f.call('handoff_review', { revision: f.revision(), resultId: result.command.resultId, snapshotId: result.snapshot.id, decision: 'accept', reason: 'old view' }), errorCode('CHAT_CHANGED_AFTER_COLLECTION'));
});
test('a genuine later user turn can be collected without sending a model request or using the rework allowance', async (t) => {
    const f = await setup(t);
    await f.tools.call('handoff_dispatch', f.args);
    f.idle();
    const first = await f.tools.call('handoff_managed_collect', { commandId: f.command.id, conversationId: 'original-chat' });
    await f.call('handoff_review', { revision: f.revision(), resultId: first.command.resultId, snapshotId: first.snapshot.id, decision: 'accept', reason: 'first fixture accepted' });
    const same = await f.tools.call('handoff_managed_collect', { commandId: f.command.id, conversationId: 'original-chat' });
    assert.equal(same.unchanged, true);
    f.change();
    const latest = await f.tools.call('handoff_managed_collect', { commandId: f.command.id, conversationId: 'original-chat' });
    assert.notEqual(latest.command.resultId, first.command.resultId);
    assert.notEqual(latest.snapshot.id, first.snapshot.id);
    assert.equal(f.sends(), 1);
    assert.equal(f.ledger.getTask('task-a').reworkCount, 0);
    await assert.rejects(f.call('handoff_review', { revision: f.revision(), resultId: first.command.resultId, snapshotId: first.snapshot.id, decision: 'accept', reason: 'old fixture view' }), errorCode('STALE_RESULT'));
});
test('a collection can include explicitly selected files added by later user requirements', async (t) => {
    const f = await setup(t);
    await f.tools.call('handoff_dispatch', f.args);
    f.idle();
    const context = { commandId: f.command.id, conversationId: 'original-chat' };
    const first = await f.tools.call('handoff_managed_collect', context);
    await f.call('handoff_review', { revision: f.revision(), resultId: first.command.resultId, snapshotId: first.snapshot.id, decision: 'accept', reason: 'first view' });
    const inspected = await f.tools.call('handoff_managed_inspect', context);
    writeFileSync(path.join(inspected.attempt.request.directory, 'added.txt'), 'new user deliverable');
    const latest = await f.tools.call('handoff_managed_collect', { ...context, files: ['input.txt', 'added.txt'] });
    assert.deepEqual(latest.snapshot.files.map((file) => file.path), ['input.txt', 'added.txt']);
    assert.notEqual(latest.command.resultId, first.command.resultId);
    assert.equal(f.sends(), 1);
    assert.equal(f.ledger.getTask('task-a').reworkCount, 0);
    await assert.rejects(f.tools.call('handoff_prepare_commit', { snapshotId: first.snapshot.id, revision: f.revision(), conversationId: 'original-chat' }), errorCode('REVIEW_REQUIRED'));
    const again = await f.tools.call('handoff_managed_collect', context);
    assert.equal(again.unchanged, true);
    assert.equal(again.snapshot.files.length, 2);
});
test('user continuation invalidates a GPT result derived from the earlier remote snapshot', async (t) => {
    const f = await setup(t);
    await f.tools.call('handoff_dispatch', f.args);
    f.idle();
    const original = await f.tools.call('handoff_managed_collect', { commandId: f.command.id, conversationId: 'original-chat' });
    const command = f.enqueue('task-a', 'work');
    const context = { commandId: command.id, conversationId: 'original-chat' };
    await f.tools.call('handoff_work_begin', { ...context, seedSnapshotId: original.snapshot.id });
    const final = await f.tools.call('handoff_work_finish', { ...context, summary: 'local finish', acceptanceNotes: ['fixture'], files: ['input.txt'], deletions: [] });
    f.change();
    await assert.rejects(f.call('handoff_review', { revision: f.revision(), resultId: final.command.resultId, snapshotId: final.snapshot.id,
        decision: 'accept', reason: 'outdated source' }), errorCode('CHAT_CHANGED_AFTER_COLLECTION'));
});
test('formal shared pipeline accepts an actual fixture file, verifies backup, commits and archives once', async (t) => {
    const f = await setup(t);
    await f.tools.call('handoff_dispatch', f.args);
    f.idle();
    const result = await f.tools.call('handoff_managed_collect', { commandId: f.command.id, conversationId: 'original-chat' });
    await f.call('handoff_review', { revision: f.revision(), resultId: result.command.resultId, snapshotId: result.snapshot.id, decision: 'accept', reason: 'actual fixture bytes verified' });
    const commit = await f.tools.call('handoff_prepare_commit', { conversationId: 'original-chat', revision: f.revision(), snapshotId: result.snapshot.id });
    assert.equal(readFileSync(path.join(f.tools.files.backupDirectory(commit.id), 'input.txt'), 'utf8'), 'only designated task content\n');
    await f.tools.call('handoff_apply_commit', { conversationId: 'original-chat', commitId: commit.id });
    assert.equal(readFileSync(path.join(f.resources, 'input.txt'), 'utf8'), 'fixture worker result\n');
    const final = await f.call('handoff_complete', { revision: f.revision(), resultId: result.command.resultId });
    assert.equal(final.stage, 'completed');
    assert.equal(final.chatManagement.status, 'archived');
    assert.equal(f.sends(), 1);
});
//# sourceMappingURL=managed-worker.test.js.map