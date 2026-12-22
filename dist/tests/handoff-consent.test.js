import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { HandoffConsent, HANDOFF_QUESTION_MS } from '../src/handoff-consent.js';
import { ToolStore } from '../src/tool-store.js';
import { assessQuota, observeQuota } from '../src/quota.js';
import { baseTime, fixture, errorCode } from './helpers.js';
function setup(t, initialUsed = 82) {
    const f = fixture(t), store = new ToolStore(path.join(f.root, 'consent.sqlite'));
    f.onCleanup(() => store.close());
    let now = baseTime, used = initialUsed;
    const quota = () => assessQuota(observeQuota({ ordinaryUsageAllowed: true, rateLimits: { spendControlReached: false,
            primary: { usedPercent: used, windowDurationMins: 300, resetsAt: Math.floor(now / 1000) + 3600 },
            secondary: { usedPercent: 10, windowDurationMins: 10080, resetsAt: Math.floor(now / 1000) + 604800 } } }, now, now), undefined, now);
    const gate = new HandoffConsent(store, quota, () => now), task = { taskId: 'task-a', conversationId: 'original-chat', title: 'Known authorized task' };
    return { store, gate, task, quota, setUsed: (value) => { used = value; }, advance: (ms) => { now += ms; }, recover: () => { used = 1; store.noteConsentRecovery(++now); }, low: () => { used = 82; } };
}
test('20 percent and the former 28 percent trigger do not ask; 19 percent requires a choice', async (t) => {
    for (const used of [72, 80, 81]) {
        const f = setup(t, used);
        let prompts = 0;
        const result = await f.gate.confirm(f.task, async () => { prompts++; return 'decline'; });
        assert.equal(prompts, used > 80 ? 1 : 0);
        assert.equal(result.allowed, used <= 80);
    }
});
test('explicit acceptance allows only the bound task and conversation without waiting', async (t) => {
    const f = setup(t);
    let calls = 0;
    assert.throws(() => f.gate.assertAllowed(f.task.taskId, f.task.conversationId), errorCode('HANDOFF_CONFIRMATION_REQUIRED'));
    assert((await f.gate.confirm(f.task, async () => { calls++; return 'handoff'; })).allowed);
    await f.gate.confirm(f.task, async () => { calls++; return 'decline'; });
    assert.equal(calls, 1);
    assert.throws(() => f.gate.assertAllowed('task-b', f.task.conversationId), errorCode('HANDOFF_CONFIRMATION_REQUIRED'));
    assert.throws(() => f.gate.assertAllowed(f.task.taskId, 'other-chat'), errorCode('HANDOFF_CONFIRMATION_REQUIRED'));
});
test('unanswered question defaults to handoff only after the full 30 seconds', async (t) => {
    const f = setup(t);
    const result = await f.gate.confirm(f.task, async (offer) => {
        assert.equal(offer.deadlineAt - offer.createdAt, HANDOFF_QUESTION_MS);
        f.advance(30_000);
        return 'timeout';
    });
    assert(result.allowed);
    assert.equal(result.record?.reason, 'unanswered-30s-default-handoff');
});
test('early timeout, missing UI and transport failure never imply user silence', async (t) => {
    for (const mode of ['early', 'missing', 'error']) {
        const f = setup(t);
        const result = await f.gate.confirm({ ...f.task, taskId: mode }, mode === 'missing' ? undefined : async () => { if (mode === 'error')
            throw Error('disconnected'); return 'timeout'; });
        assert.equal(result.allowed, false);
        assert.equal(result.record?.phase, 'unavailable');
    }
});
test('decline and cancel persist across duplicates and database connections; explicit reconsider asks again', async (t) => {
    const f = setup(t);
    let calls = 0;
    await f.gate.confirm(f.task, async () => { calls++; return 'decline'; });
    await f.gate.confirm(f.task, async () => { calls++; return 'handoff'; });
    assert.equal(calls, 1);
    assert.equal(f.gate.status(f.task.taskId, f.task.conversationId).nextAction, 'continue-gpt-work');
    const same = new HandoffConsent(f.store, () => ({ state: 'ready', allowWork: false, allowHandoff: true }));
    assert.equal(same.current(f.task.taskId, f.task.conversationId)?.phase, 'declined');
    const cancelled = await f.gate.confirm({ ...f.task, reconsider: true }, async () => { calls++; return 'cancelled'; });
    assert.equal(cancelled.allowed, false);
    assert.equal(cancelled.continueGpt, false);
    assert.equal(cancelled.record?.reason, 'user-cancelled-question');
    const accepted = await f.gate.confirm({ ...f.task, reconsider: true }, async () => { calls++; return 'handoff'; });
    assert(accepted.allowed);
    assert.equal(calls, 3);
});
test('declining lets only this task continue while both native windows remain usable', async (t) => {
    const f = setup(t);
    const result = await f.gate.confirm(f.task, async () => 'decline');
    assert.equal(result.continueGpt, true);
    assert.equal(result.allowed, false);
    assert.equal(result.required, false);
    assert.equal(f.gate.status('other-task', f.task.conversationId).continueGpt, false);
    assert.equal(f.gate.status(f.task.taskId, 'other-chat').continueGpt, false);
    f.setUsed(99);
    assert.equal(f.gate.status(f.task.taskId, f.task.conversationId).continueGpt, true);
    f.setUsed(100);
    const exhausted = f.gate.status(f.task.taskId, f.task.conversationId);
    assert.equal(exhausted.continueGpt, false);
    assert.equal(exhausted.nextAction, 'wait-quota');
    f.setUsed(99);
    for (const state of ['unknown', 'stale', 'blocked']) {
        const gate = new HandoffConsent(f.store, () => ({ ...f.quota(), state }));
        assert.equal(gate.status(f.task.taskId, f.task.conversationId).continueGpt, false);
    }
});
test('concurrent calls show one question and an interrupted origin cannot auto approve', async (t) => {
    const f = setup(t), controller = new AbortController();
    let finish, calls = 0;
    const a = f.gate.confirm(f.task, async () => { calls++; return new Promise(resolve => { finish = resolve; }); }, controller.signal);
    const b = await f.gate.confirm(f.task, async () => { calls++; return 'handoff'; });
    assert.equal(b.record?.phase, 'waiting');
    assert.equal(calls, 1);
    f.advance(30_000);
    controller.abort();
    finish('timeout');
    const result = await a;
    assert.equal(result.allowed, false);
    assert.equal(result.record?.phase, 'interrupted');
});
test('actual healthy observation rearms the next threshold episode, without a timer reasking a refusal', async (t) => {
    const f = setup(t);
    await f.gate.confirm(f.task, async () => 'decline');
    f.advance(600_000);
    assert.equal(f.gate.status(f.task.taskId, f.task.conversationId).record?.phase, 'declined');
    f.recover();
    assert.equal(f.gate.current(f.task.taskId, f.task.conversationId), null);
    f.low();
    assert((await f.gate.confirm(f.task, async () => 'handoff')).allowed);
});
test('approved handoff survives 17 to 9 percent drop and quota recovery without another prompt', async (t) => {
    const f = setup(t, 83);
    let prompts = 0;
    await f.gate.confirm(f.task, async () => { prompts++; return 'handoff'; });
    for (const used of [91, 99, 100]) {
        f.setUsed(used);
        const status = f.gate.status(f.task.taskId, f.task.conversationId);
        assert.equal(status.record?.phase, 'approved');
        assert.equal(status.allowed, true);
        assert.doesNotThrow(() => f.gate.assertAllowed(f.task.taskId, f.task.conversationId));
        await f.gate.confirm(f.task, async () => { prompts++; return 'decline'; });
    }
    f.recover();
    f.low();
    assert.equal(f.gate.current(f.task.taskId, f.task.conversationId)?.phase, 'approved');
    assert.equal(prompts, 1);
});
test('first confirmation at 9 percent and visible timeout crossing the reserve floor allow handoff', async (t) => {
    const low = setup(t, 91);
    let prompts = 0;
    assert.throws(() => low.gate.assertAllowed(low.task.taskId, low.task.conversationId), errorCode('HANDOFF_CONFIRMATION_REQUIRED'));
    assert.equal((await low.gate.confirm(low.task, async () => { prompts++; return 'handoff'; })).allowed, true);
    assert.equal(prompts, 1);
    const timed = setup(t, 83);
    const result = await timed.gate.confirm(timed.task, async () => { timed.setUsed(99); timed.advance(30_000); return 'timeout'; });
    assert.equal(result.record?.phase, 'approved');
    assert.equal(result.allowed, true);
});
test('approved consent is retained through unknown, stale or account-blocked quota with an accurate error', async (t) => {
    const f = setup(t);
    await f.gate.confirm(f.task, async () => 'handoff');
    for (const state of ['unknown', 'stale', 'blocked']) {
        const gate = new HandoffConsent(f.store, () => ({ ...f.quota(), state, allowWork: false, allowHandoff: false }));
        assert.equal(gate.status(f.task.taskId, f.task.conversationId).record?.phase, 'approved');
        assert.equal(gate.status(f.task.taskId, f.task.conversationId).allowed, false);
        assert.throws(() => gate.assertAllowed(f.task.taskId, f.task.conversationId), errorCode('QUOTA_NOT_READY'));
    }
});
test('quota recovery while a question is visible neither bypasses it nor loses the later refusal', async (t) => {
    const f = setup(t);
    let finish, prompts = 0;
    const pending = f.gate.confirm(f.task, async () => { prompts++; return new Promise(resolve => { finish = resolve; }); });
    f.recover();
    assert.equal(f.gate.status(f.task.taskId, f.task.conversationId).allowed, false);
    f.low();
    await f.gate.confirm(f.task, async () => { prompts++; return 'handoff'; });
    assert.equal(prompts, 1);
    finish('decline');
    await pending;
    assert.equal(f.gate.status(f.task.taskId, f.task.conversationId).record?.phase, 'declined');
    assert.equal(f.gate.status(f.task.taskId, f.task.conversationId).allowed, false);
});
//# sourceMappingURL=handoff-consent.test.js.map