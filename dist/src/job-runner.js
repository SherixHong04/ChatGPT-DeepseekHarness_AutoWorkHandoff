import { parseArgs } from 'node:util';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { HandoffError, id, requireCondition } from './contracts.js';
import { digest } from './packet.js';
import { HarnessWorker } from './harness-worker.js';
import { TaskTools } from './task-tools.js';
export async function runJob(configFile, commandId, token, workerOptions = {}) {
    id(commandId);
    id(token);
    const tools = new TaskTools(configFile);
    let worker, acquired = false;
    try {
        const job = tools.store.update(commandId, token, previous => {
            requireCondition(previous.phase === 'reserved' && previous.configSha256 === digest(tools.config), 'JOB_NOT_RESERVED', '执行意图已处理或配置已变化，不重发。');
            acquired = true;
            return { ...previous, phase: 'running', pid: process.pid, updatedAt: Date.now() };
        });
        const command = tools.ledger.getCommand(commandId);
        const packet = tools.ledger.getPacket(command.taskId).packet;
        tools.assertHandoffDispatchAllowed(command.taskId, packet.conversationId);
        worker = new HarnessWorker(tools.ledger, tools.files, JSON.parse(readFileSync(tools.config.endpointFile, 'utf8')), workerOptions);
        const result = await worker.dispatch(commandId, job.plan ?? undefined);
        tools.store.update(commandId, token, previous => ({ ...previous, phase: result.command.status === 'unknown' ? 'unknown' : 'settled', updatedAt: Date.now() }));
    }
    catch (error) {
        if (acquired)
            tools.store.update(commandId, token, previous => ({ ...previous, phase: 'unknown',
                errorCode: error instanceof HandoffError ? error.code : 'JOB_FAILED', updatedAt: Date.now() }));
        throw error;
    }
    finally {
        worker?.close();
        tools.close();
    }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        const { values } = parseArgs({ options: { config: { type: 'string' }, command: { type: 'string' }, token: { type: 'string' } } });
        requireCondition(values.config && values.command && values.token, 'JOB_ARGUMENTS_REQUIRED', '缺少后台执行参数。');
        await runJob(values.config, values.command, values.token);
    }
    catch {
        process.exitCode = 2;
    }
}
//# sourceMappingURL=job-runner.js.map