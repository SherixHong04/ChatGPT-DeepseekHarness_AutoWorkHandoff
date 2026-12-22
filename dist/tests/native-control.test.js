import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { NativeControl, codexLauncher, nativeFailureCode } from '../src/native-control.js';
import { WakeStore, checkWake, findWakeReceipt } from '../src/local-wake.js';
import { fixture } from './helpers.js';
function nativeFixture(t, refuseStdio = false) {
    const f = fixture(t), bin = path.join(f.root, 'node_modules/@openai/codex/bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({ type: 'module' }));
    fs.writeFileSync(path.join(bin, 'codex.js'), `
    import fs from 'node:fs';
    import path from 'node:path';
    import {fileURLToPath} from 'node:url';
    import {createInterface} from 'node:readline';
    const root=fileURLToPath(new URL('../../../../',import.meta.url));
    if(process.argv.includes('proxy')) {
      process.stderr.write('Error: failed to connect. (os error 10061) private-payload-must-not-be-recorded');
      process.exit(1);
    }
    if(${refuseStdio}) process.exit(1);
    const lines=createInterface({input:process.stdin});
    let queued=null;
    lines.on('line',line=>{
      const request=JSON.parse(line);
      if(request.id===undefined) return;
      const {method,params}=request;
      fs.appendFileSync(path.join(root,'methods.jsonl'),JSON.stringify({method})+'\\n');
      let result={};
      if(method==='account/rateLimits/read') result={ordinaryUsageAllowed:true,rateLimits:{spendControlReached:false,
        primary:{usedPercent:1,windowDurationMins:300,resetsAt:Math.floor(Date.now()/1000)+3600},
        secondary:{usedPercent:1,windowDurationMins:10080,resetsAt:Math.floor(Date.now()/1000)+604800}}};
      if(method==='thread/read') result={thread:{id:params.threadId,status:{type:'notLoaded'}}};
      if(method==='thread/turns/list') result={data:[{id:'previous-turn',status:'completed'}]};
      if(method==='thread/queue/add') {
        queued={id:'fixture-submission',clientUserMessageId:params.clientUserMessageId};
        result={queuedSubmission:queued};
      }
      if(method==='thread/queue/list') result={data:queued?[queued]:[]};
      process.stdout.write(JSON.stringify({id:request.id,result})+'\\n');
    });
  `);
    const previousPath = process.env.PATH;
    process.env.PATH = f.root;
    f.onCleanup(() => { if (previousPath === undefined)
        delete process.env.PATH;
    else
        process.env.PATH = previousPath; });
    return f;
}
test('a refused proxy falls back to official stdio and queues an unloaded original chat exactly once', async (t) => {
    const f = nativeFixture(t), store = new WakeStore(path.join(f.root, 'wake'));
    f.onCleanup(() => store.close());
    const control = await NativeControl.connect({ allowStdio: true });
    try {
        assert.equal(control.transport, 'native-stdio-owner-queue');
        assert.equal(control.fallbackReason, 'NATIVE_PROXY_REFUSED');
        const job = store.schedule({ taskId: 'authorized-task', conversationId: 'origin-a', dueAt: Date.now() - 1, message: 'Review the existing result' });
        const sent = await checkWake(store, job.id, control);
        assert.equal(sent.phase, 'queued');
        assert.equal(sent.evidence?.deliveryMode, 'persist-to-native-owner-queue');
        assert.equal(sent.evidence?.fallbackReason, 'NATIVE_PROXY_REFUSED');
        await checkWake(store, job.id, control, () => Date.now() + 120_001);
        await assert.rejects(control.request('thread/resume', { threadId: 'origin-a' }), /METHOD_NOT_ALLOWED/);
        assert.equal(await findWakeReceipt(control, job, store.directory), null);
        const methods = fs.readFileSync(path.join(f.root, 'methods.jsonl'), 'utf8').trim().split('\n')
            .map(line => JSON.parse(line).method);
        assert.equal(methods.filter(method => method === 'thread/queue/add').length, 1);
        assert.equal(methods.includes('thread/start'), false);
        assert.equal(methods.includes('turn/start'), false);
        assert.equal(methods.includes('thread/resume'), false);
    }
    finally {
        control.close();
    }
});
test('legacy proxy-only jobs report the refusal without starting another transport', async (t) => {
    const f = nativeFixture(t);
    await assert.rejects(NativeControl.connect(), error => {
        assert.equal(nativeFailureCode(error), 'NATIVE_PROXY_REFUSED');
        assert.equal(String(error).includes('private-payload'), false);
        return true;
    });
    assert.equal(fs.existsSync(path.join(f.root, 'methods.jsonl')), false);
});
test('the normal CLI checks connectivity when scheduling and delivers a due job through fallback', async (t) => {
    const f = nativeFixture(t), state = path.join(f.root, 'wake-cli');
    const entry = fileURLToPath(new URL('../src/local-wake-cli.js', import.meta.url));
    const run = (args) => promisify(execFile)(process.execPath, [entry, ...args, '--state', state], { timeout: 10_000 });
    const scheduled = JSON.parse((await run(['schedule', '--thread', 'origin-a', '--task', 'authorized-task',
        '--at', new Date(Date.now() - 1000).toISOString(), '--message', 'Review the existing result'])).stdout);
    assert.equal(scheduled.connectionCheck.connected, true);
    assert.equal(scheduled.connectionCheck.queueSupported, true);
    assert.equal(scheduled.connectionCheck.activationVerified, false);
    assert.equal(scheduled.connectionCheck.transport, 'native-stdio-owner-queue');
    await run(['watch', '--once']);
    const status = JSON.parse((await run(['status', '--id', scheduled.id])).stdout);
    assert.equal(status.job.phase, 'queued');
    assert.equal(status.job.requestId, scheduled.requestId);
});
test('a failed stdio startup rejects promptly without leaving an initialization timer', async (t) => {
    nativeFixture(t, true);
    await assert.rejects(NativeControl.connect({ allowStdio: true }), error => nativeFailureCode(error) === 'NATIVE_CONNECTION_CLOSED');
});
test('a failed schedule preflight reports failure while preserving the registered timer', async (t) => {
    const f = nativeFixture(t, true), state = path.join(f.root, 'offline-wake');
    const entry = fileURLToPath(new URL('../src/local-wake-cli.js', import.meta.url));
    await assert.rejects(promisify(execFile)(process.execPath, [entry, 'schedule', '--state', state, '--thread', 'origin-a',
        '--task', 'authorized-task', '--at', new Date(Date.now() + 60_000).toISOString(), '--message', 'Review the existing result']), error => {
        const failure = error;
        assert.equal(failure.code, 2);
        const result = JSON.parse(failure.stdout);
        assert.equal(result.connectionCheck.connected, false);
        assert.equal(result.connectionCheck.failureCode, 'NATIVE_CONNECTION_CLOSED');
        const store = new WakeStore(state);
        try {
            assert.equal(store.get(result.id).phase, 'pending');
        }
        finally {
            store.close();
        }
        return true;
    });
});
test('launcher resolution prefers an installed executable over an earlier npm wrapper', t => {
    const f = nativeFixture(t), later = path.join(f.root, 'desktop');
    fs.mkdirSync(later);
    const exe = path.join(later, process.platform === 'win32' ? 'codex.exe' : 'codex');
    fs.writeFileSync(exe, 'fixture only, never executed');
    assert.deepEqual(codexLauncher([f.root, later].join(path.delimiter)), { command: exe, args: [] });
});
//# sourceMappingURL=native-control.test.js.map