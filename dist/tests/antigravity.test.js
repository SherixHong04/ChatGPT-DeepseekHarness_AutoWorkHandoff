import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fixture, baseTime, errorCode } from './helpers.js';
import { TaskTools } from '../src/task-tools.js';
import { protocol, consume, observeEvent, geminiReady } from '../src/antigravity.js';
import { validDesktopReply } from '../src/desktop-question.js';
async function setup(t) {
    const f = fixture(t), queueRoot = path.join(f.root, 'queue'), workspaceRoot = path.join(f.root, 'gemini');
    mkdirSync(queueRoot);
    mkdirSync(workspaceRoot);
    const p = { workspaceRoot, queueRoot, enabledAt: baseTime, runtime: f.root, server: 'unused' };
    const endpointFile = path.join(f.root, 'endpoint.json'), config = path.join(f.root, 'tools.json');
    writeFileSync(endpointFile, JSON.stringify({ launcher: path.join(f.root, 'dsh.cmd'), profile: 'work-handoff-fixture', provider: 'deepseek-account', model: 'test' }));
    writeFileSync(config, JSON.stringify({ schemaVersion: 1, db: path.join(f.root, 'tasks.sqlite'), store: path.join(f.root, 'tool-records.sqlite'),
        workRoot: f.workRoot, resourceRoots: [f.resources], endpointFile,
        workerRouting: { defaultProvider: 'harness', antigravity: { chatManagement: { queueRoot, workspaceRoot, enabledAt: baseTime } } } }));
    let now = baseTime;
    const tools = new TaskTools(config, { clock: () => now, launchJob: () => { throw Error('unexpected legacy launcher'); } });
    f.onCleanup(() => tools.close());
    const heartbeat = (at = Date.now()) => writeFileSync(path.join(queueRoot, 'ready.json'), JSON.stringify({ protocol, workspaceRoot, pid: process.pid, at }));
    const ctx = { taskId: 'task-a', conversationId: 'original-chat' }, offer = { ...ctx, title: 'Gemini fixture' };
    await tools.call('handoff_record_quota', { observedAt: now, usage: { ordinaryUsageAllowed: true,
            rateLimits: { spendControlReached: false, primary: { usedPercent: 83, windowDurationMins: 300, resetsAt: now / 1000 + 3600 },
                secondary: { usedPercent: 10, windowDurationMins: 10080, resetsAt: now / 1000 + 604800 } } } });
    const revision = () => tools.ledger.getTask(ctx.taskId).revision;
    async function publish() {
        const r = await tools.call('handoff_publish', { input: { ...f.input(), deadlineAt: null }, revision: null });
        assert.equal(r.executor.provider, 'antigravity');
        const chat = await tools.call('handoff_chat_prepare', ctx);
        const c = tools.ledger.enqueue(ctx.taskId, revision(), { idempotencyKey: randomUUID(), packetVersion: 1, side: 'harness', kind: 'execute', instructions: 'fixture' });
        return { id: c.id, sessionId: chat.binding.sessionId, args: { conversationId: ctx.conversationId, commandId: c.id }, plan: { outputs: ['input.txt'], deletions: [] } };
    }
    return { ...f, tools, p, offer, ctx, heartbeat, publish, revision, advance: (ms) => { now += ms; } };
}
test('Gemini choice requires live plugin, matching offer and original conversation; timeout retains DeepSeek', async (t) => {
    const { p, tools, heartbeat, offer, advance } = await setup(t);
    assert.equal(geminiReady(p), false);
    heartbeat(Date.now() - 13000);
    assert.equal(geminiReady(p), false);
    const no = await tools.call('handoff_confirm', offer, { prompt: async () => 'gemini' });
    assert.equal(no.allowed, false);
    heartbeat();
    assert(geminiReady(p));
    const yes = await tools.call('handoff_confirm', { ...offer, reconsider: true }, { prompt: async (o) => { assert(o.geminiAvailable); return 'gemini'; } });
    assert.equal(yes.record.provider, 'antigravity');
    const timeout = await tools.call('handoff_confirm', { ...offer, taskId: 'another' }, { prompt: async () => { advance(30000); return 'timeout'; } });
    assert.equal(timeout.record.provider, 'harness');
    const row = { requestId: 'a', kind: 'answer', answer: 'gemini', shownAt: 1, visibleMs: 110 };
    const o = { requestId: 'a', geminiAvailable: true };
    assert(validDesktopReply(row, o, 1));
    assert(!validDesktopReply(row, { ...o, lockedProvider: 'harness' }, 1));
    assert(!validDesktopReply(row, { ...o, geminiAvailable: false }, 1));
});
test('Gemini routes to its own copy, ignores unrelated activity, waits, recollects and backs up before commit', async (t) => {
    const { tools, ctx, p, heartbeat, offer, publish, revision, resources } = await setup(t);
    heartbeat();
    await tools.call('handoff_confirm', offer, { prompt: async () => 'gemini' });
    const { id, args, plan, sessionId } = await publish();
    await assert.rejects(tools.call('handoff_chat_status', { ...ctx, conversationId: 'wrong' }), errorCode('WRONG_CONVERSATION'));
    heartbeat(0);
    await assert.rejects(tools.call('handoff_dispatch', { ...args, plan }), errorCode('ANTIGRAVITY_OFFLINE'));
    assert.equal(tools.ledger.getCommand(id).status, 'queued');
    heartbeat();
    const started = tools.call('handoff_dispatch', { ...args, plan });
    const conversationId = randomUUID();
    let count = 0, lastUserInput = '';
    const event = (hookEventName, extra = {}) => observeEvent(p, { conversationId, rootConversationId: conversationId,
        hookEventName, lastUserInput, modelName: 'gemini-test', ...extra });
    const send = async (argv) => {
        count++;
        assert.equal(argv[0], 'new-conversation');
        assert(argv.includes('--model=pro'));
        lastUserInput = argv.at(-1);
        event('PreInvocation', { rootConversationId: randomUUID() });
        event('PreInvocation', { lastUserInput: lastUserInput + 'edited' });
        assert(!existsSync(path.join(p.queueRoot, sessionId + '.json')));
        event('PreInvocation');
        return '';
    };
    await new Promise(r => setImmediate(r));
    await consume(p, id, send);
    assert.equal((await started).started, true);
    await consume(p, id, send);
    assert.equal(count, 1);
    assert.equal((await tools.call('handoff_dispatch', { ...args, plan })).started, false);
    const collect = () => tools.call('handoff_managed_collect', args);
    for (const extra of [{ fullyIdle: false, terminationReason: 'NO_TOOL_CALL' }, { fullyIdle: true, terminationReason: 'ERROR' }]) {
        event('Stop', extra);
        await assert.rejects(collect(), errorCode('HARNESS_STILL_WORKING'));
    }
    const finish = () => event('Stop', { fullyIdle: true, terminationReason: 'NO_TOOL_CALL' });
    const result = path.join(p.workspaceRoot, id, 'input.txt');
    writeFileSync(result, 'first\n');
    finish();
    const first = await collect();
    lastUserInput = 'update the example';
    event('PreInvocation');
    const review = (r) => tools.call('handoff_review', { ...ctx, revision: revision(), resultId: r.command.resultId, snapshotId: r.snapshot.id, decision: 'accept', reason: 'verified' });
    await assert.rejects(review(first), errorCode('CHAT_NOT_READY_FOR_REVIEW'));
    writeFileSync(result, 'second\n');
    finish();
    const second = await collect();
    assert.notEqual(first.snapshot.id, second.snapshot.id);
    assert.equal(second.run.messages.length, 1);
    assert.equal(second.run.messages[0].text, lastUserInput);
    await review(second);
    const commit = await tools.call('handoff_prepare_commit', { conversationId: ctx.conversationId, revision: revision(), snapshotId: second.snapshot.id });
    assert.equal(readFileSync(path.join(tools.files.backupDirectory(commit.id), 'input.txt'), 'utf8'), 'only designated task content\n');
    await tools.call('handoff_apply_commit', { conversationId: ctx.conversationId, commitId: commit.id });
    assert.equal(readFileSync(path.join(resources, 'input.txt'), 'utf8'), 'second\n');
    const completed = await tools.call('handoff_complete', { ...ctx, revision: revision(), resultId: second.command.resultId });
    assert.equal(completed.stage, 'completed');
    assert.equal(completed.chatManagement.reason, 'ANTIGRAVITY_ARCHIVE_MANUAL');
});
test('tampered task sheet cannot dispatch and uncertain command cannot retry', async (t) => {
    const { tools, p, heartbeat, offer, publish } = await setup(t);
    heartbeat();
    await tools.call('handoff_confirm', offer, { prompt: async () => 'gemini' });
    const { id, args, plan } = await publish();
    const started = tools.call('handoff_dispatch', { ...args, plan });
    await new Promise(r => setImmediate(r));
    const ticket = JSON.parse(readFileSync(path.join(p.queueRoot, 'request-' + id + '.json'), 'utf8'));
    writeFileSync(path.join(p.workspaceRoot, id, 'work-handoff-' + ticket.nonce + '.txt'), 'changed');
    let sends = 0;
    await consume(p, id, async () => { sends++; return ''; });
    await assert.rejects(started, errorCode('GEMINI_NOTE_CHANGED'));
    assert.equal(sends, 0);
    assert.equal(tools.ledger.getCommand(id).status, 'unknown');
    assert.equal((await tools.call('handoff_dispatch', { ...args, plan })).started, false);
});
//# sourceMappingURL=antigravity.test.js.map