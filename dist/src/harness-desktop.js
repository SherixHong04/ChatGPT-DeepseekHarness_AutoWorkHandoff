import path from 'node:path';
import { spawn } from 'node:child_process';
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { requireCondition, text } from './contracts.js';
import { CHAT_PROTOCOL, readChatJson } from './harness-chats.js';
import { RUN_PROTOCOL } from './managed-session.js';
import { checkedRoot, resourcePath } from './packet.js';
export function harnessDesktopPath(value) {
    const executable = text(value, 'Harness桌面程序', 4096);
    requireCondition(path.isAbsolute(executable) && path.extname(executable).toLowerCase() === '.exe', 'INVALID_HARNESS_DESKTOP', 'Harness桌面程序必须是本机安装的.exe绝对路径。');
    return path.normalize(executable);
}
function marker(policy, name) {
    const file = resourcePath(policy.queueRoot, name, false);
    try {
        return readChatJson(file);
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return null;
        throw error;
    }
}
function processAlive(pid) {
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (error) {
        return error.code === 'EPERM';
    }
}
function assertQueueClear(queueRoot, prefix, requestName) {
    const requests = resourcePath(queueRoot, prefix + 'requests', false);
    if (!existsSync(requests))
        return;
    for (const filename of readdirSync(requests).filter(name => requestName.test(name))) {
        requireCondition(existsSync(resourcePath(queueRoot, prefix + 'responses/' + filename, false)), 'HARNESS_DESKTOP_UNRESOLVED_REQUEST', '仍有旧的Harness请求未收到回执。先核对旧请求，再自动启动以免意外执行。');
    }
}
async function launchDesktop(executable) {
    const file = resourcePath(checkedRoot(path.dirname(executable)), path.basename(executable), false);
    requireCondition(process.platform === 'win32' && existsSync(file) && lstatSync(file).isFile(), 'HARNESS_DESKTOP_LAUNCH_FAILED', '找不到配置的Harness桌面程序，请检查安装位置。');
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_OPTIONS;
    delete env.NODE_PATH;
    await new Promise((resolve, reject) => {
        const child = spawn(file, [], { cwd: path.dirname(file), env, detached: true, stdio: 'ignore', windowsHide: false });
        child.once('error', reject);
        child.once('spawn', () => { child.unref(); resolve(); });
    });
}
/** The desktop bridge is ready only while the local host process is alive. */
export class HarnessDesktop {
    executable;
    policy;
    launch;
    timeoutMs;
    startup;
    constructor(executable, policy, launch = launchDesktop, timeoutMs = 30_000) {
        this.executable = executable;
        this.policy = policy;
        this.launch = launch;
        this.timeoutMs = timeoutMs;
    }
    isReady() {
        const chat = marker(this.policy, 'ready.json');
        const run = marker(this.policy, 'run-ready.json');
        return chat?.protocol === CHAT_PROTOCOL && chat.workspaceRoot === this.policy.workspaceRoot
            && chat.enabledAt === this.policy.enabledAt && run?.protocol === RUN_PROTOCOL
            && run.workspaceRoot === this.policy.workspaceRoot && typeof run.pid === 'number'
            && Number.isInteger(run.pid) && run.pid > 0 && run.pid <= 0x7fff_ffff && processAlive(run.pid);
    }
    async ensureReady(signal) {
        signal?.throwIfAborted();
        if (this.isReady())
            return;
        this.startup ??= this.start().finally(() => { this.startup = undefined; });
        await this.startup;
        signal?.throwIfAborted();
    }
    async start() {
        assertQueueClear(this.policy.queueRoot, 'run-', /^[a-f0-9-]{36}\.json$/);
        assertQueueClear(this.policy.queueRoot, '', /^[a-f0-9]{64}(?:-[a-f0-9-]{36})?\.json$/);
        const deadline = Date.now() + this.timeoutMs;
        try {
            await this.launch(this.executable);
        }
        catch {
            requireCondition(false, 'HARNESS_DESKTOP_LAUNCH_FAILED', '无法启动Harness桌面程序。请检查安装位置及Windows是否允许当前用户启动。');
        }
        while (!this.isReady() && Date.now() < deadline)
            await delay(Math.min(200, deadline - Date.now()));
        requireCondition(this.isReady(), 'HARNESS_DESKTOP_START_TIMEOUT', 'Harness桌面程序已发起启动，但未在等待时间内接通当前交接工作区。请检查桌面是否需要登录或插件是否已启用，然后在原对话重试。');
    }
}
//# sourceMappingURL=harness-desktop.js.map