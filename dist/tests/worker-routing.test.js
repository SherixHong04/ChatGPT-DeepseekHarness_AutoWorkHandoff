import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import { fixture, errorCode, baseTime } from './helpers.js';
import { ToolStore } from '../src/tool-store.js';
import { workerRouting, assignment, workerReadiness } from '../src/worker-routing.js';
import { readKimiEndpoint, KimiControl } from '../src/kimi-control.js';
import { TaskTools } from '../src/task-tools.js';
import { defaultQuotaPolicy } from '../src/quota.js';
test('old tasks remain Harness and task worker identities cannot be rebound', t => {
    const f = fixture(t), s = new ToolStore(path.join(f.root, 'tools.sqlite'));
    f.onCleanup(() => s.close());
    assert.equal(assignment(s, 'old', 'origin').provider, 'harness');
    s.pinWorker({ taskId: 'new', conversationId: 'origin', provider: 'kimi' });
    assert.equal(assignment(s, 'new', 'origin').provider, 'kimi');
    assert.throws(() => s.pinWorker({ taskId: 'new', conversationId: 'origin', provider: 'harness' }), errorCode('WORKER_ALREADY_BOUND'));
    assert.throws(() => assignment(s, 'new', 'other'), errorCode('WRONG_CONVERSATION'));
});
test('Kimi routing requires explicit local connection and separate workspace policy', t => {
    const f = fixture(t);
    assert.throws(() => workerRouting({ defaultProvider: 'kimi' }), errorCode('KIMI_NOT_CONFIGURED'));
    const routing = workerRouting({ defaultProvider: 'kimi', kimi: { endpointHandleFile: path.join(f.root, 'endpoint.json'), chatManagement: { queueRoot: f.resources, workspaceRoot: f.workRoot, enabledAt: baseTime } } });
    assert.equal(workerReadiness(routing).defaultProvider, 'kimi');
    assert.equal(workerReadiness(routing).automaticFallback, false);
    assert.equal(workerReadiness(routing).kimi.connectionFilePresent, false);
    assert.throws(() => workerRouting({ ...routing, defaultProvider: 'unknown' }), errorCode('INVALID_WORKER_PROVIDER'));
});
test('Kimi connection refuses missing handles, foreign owners and remote destinations without opening a socket', t => {
    const f = fixture(t), file = path.join(f.root, 'endpoint.json');
    assert.throws(() => readKimiEndpoint(file), errorCode('KIMI_CONNECTION_NOT_PUBLISHED'));
    const handle = { schemaVersion: 1, ownerId: 'someone-else', pid: 1, url: 'ws://127.0.0.1:1/control', auth: { mode: 'token', token: 'fixture-control-token-not-an-account-key' } };
    fs.writeFileSync(file, JSON.stringify(handle));
    assert.throws(() => readKimiEndpoint(file), errorCode('KIMI_ENDPOINT_OWNER_MISMATCH'));
    handle.ownerId = 'work-handoff-kimi-local';
    handle.url = 'wss://example.test/control';
    fs.writeFileSync(file, JSON.stringify(handle));
    assert.throws(() => readKimiEndpoint(file), errorCode('KIMI_ENDPOINT_NOT_LOCAL'));
    handle.url = 'ws://127.0.0.1:1/control?token=unsafe';
    fs.writeFileSync(file, JSON.stringify(handle));
    assert.throws(() => readKimiEndpoint(file), errorCode('KIMI_ENDPOINT_NOT_LOCAL'));
});
test('authenticated Kimi transport only reads health and never exposes raw server errors or sends model methods', async (t) => {
    const f = fixture(t), file = path.join(f.root, 'endpoint.json'), server = new WebSocketServer({ host: '127.0.0.1', port: 0, path: '/control' });
    await once(server, 'listening');
    const address = server.address();
    assert(address && typeof address === 'object');
    const token = 'fixture-control-token-not-an-account-key';
    const seen = [];
    server.on('connection', (ws, req) => { assert.equal(req.headers.authorization, 'Bearer ' + token); ws.on('message', b => { const r = JSON.parse(String(b)); seen.push(r.method); ws.send(JSON.stringify({ jsonrpc: '2.0', id: r.id, result: { ready: true } })); }); });
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, ownerId: 'work-handoff-kimi-local', pid: process.pid, url: `ws://127.0.0.1:${address.port}/control`, auth: { mode: 'token', token } }));
    let client;
    try {
        client = await KimiControl.connect(file);
        assert.deepEqual(await client.request('health'), { ready: true });
        assert.throws(() => client.request('conversations.send', { prompt: 'must not send' }), errorCode('KIMI_METHOD_NOT_VALIDATED'));
        assert.deepEqual(seen, ['health']);
    }
    finally {
        client?.close();
        server.close();
        await once(server, 'close');
    }
});
test('a new Kimi task is pinned without creating a Harness chat when Kimi is not connected', async (t) => {
    const f = fixture(t), config = path.join(f.root, 'config.json'), endpoint = path.join(f.root, 'legacy.json');
    fs.writeFileSync(endpoint, JSON.stringify({ launcher: path.join(f.root, 'dsh.cmd'), profile: 'fixture', provider: 'deepseek-account', model: 'unused' }));
    fs.writeFileSync(config, JSON.stringify({ schemaVersion: 1, db: f.db, store: path.join(f.root, 'store.sqlite'), workRoot: f.workRoot, endpointFile: endpoint, resourceRoots: [f.resources], quotaPolicy: defaultQuotaPolicy,
        workerRouting: { defaultProvider: 'kimi', kimi: { endpointHandleFile: path.join(f.root, 'missing-handle.json'), chatManagement: { queueRoot: f.root, workspaceRoot: f.workRoot, enabledAt: baseTime } } } }));
    let harnessCalls = 0;
    const tools = new TaskTools(config, { clock: () => baseTime, chatPort: { async call() { harnessCalls++; throw Error('Harness must not be called'); } } });
    f.onCleanup(() => tools.close());
    const result = await tools.call('handoff_publish', { revision: null, input: f.input('kimi-task') });
    assert.equal(result.executor.provider, 'kimi');
    await assert.rejects(tools.call('handoff_chat_prepare', { taskId: 'kimi-task', conversationId: 'original-chat' }), errorCode('KIMI_EXECUTION_NOT_READY'));
    assert.equal(harnessCalls, 0);
    assert.equal(tools.ledger.listCommands('kimi-task').length, 0);
    const caps = await tools.call('handoff_capabilities', {});
    assert.equal(caps.workerRouting.defaultProvider, 'kimi');
    assert.equal(caps.workerRouting.kimi.actualDispatchVerified, false);
});
//# sourceMappingURL=worker-routing.test.js.map