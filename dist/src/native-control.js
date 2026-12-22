import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Duplex } from 'node:stream';
import { createInterface } from 'node:readline';
import WebSocket from 'ws';
/** Prefer the installed executable over an older npm wrapper elsewhere on PATH. */
export function codexLauncher(searchPath = process.env.PATH ?? '') {
    const directories = searchPath.split(path.delimiter).filter(Boolean);
    for (const dir of directories) {
        const exe = path.join(dir, process.platform === 'win32' ? 'codex.exe' : 'codex');
        if (fs.existsSync(exe) && fs.statSync(exe).isFile())
            return { command: exe, args: [] };
    }
    for (const dir of directories) {
        const script = path.join(dir, 'node_modules/@openai/codex/bin/codex.js');
        if (fs.existsSync(script))
            return { command: process.execPath, args: [script] };
    }
    throw new NativeControlError('CODEX_CLI_NOT_FOUND');
}
export class NativeRpcError extends Error {
    code;
    constructor(code) {
        super('NATIVE_RPC_REJECTED');
        this.code = code;
    }
}
export class NativeControlError extends Error {
    code;
    constructor(code) {
        super(code);
        this.code = code;
    }
}
export function nativeFailureCode(error) {
    return error instanceof NativeControlError ? error.code : error instanceof NativeRpcError ? 'NATIVE_RPC_REJECTED' : 'NATIVE_CONNECTION_UNAVAILABLE';
}
export class NativeControl {
    child;
    transport;
    fallbackReason;
    sequence = 0;
    closed = false;
    pending = new Map();
    send;
    disposeTransport;
    constructor(child, transport, fallbackReason, socket) {
        this.child = child;
        this.transport = transport;
        this.fallbackReason = fallbackReason;
        const receive = (data) => {
            let row;
            try {
                row = JSON.parse(data.toString());
            }
            catch {
                this.fail();
                return;
            }
            if (row.id !== undefined && row.method) {
                this.send(JSON.stringify({ id: row.id, error: { code: -32601, message: 'This client does not resolve model approvals or tools.' } }));
                return;
            }
            const item = this.pending.get(row.id);
            if (!item)
                return;
            clearTimeout(item.timer);
            this.pending.delete(row.id);
            row.error ? item.reject(new NativeRpcError(Number(row.error.code))) : item.resolve(row.result);
        };
        if (socket) {
            this.send = (data, callback) => socket.send(data, callback);
            this.disposeTransport = () => socket.terminate();
            socket.on('message', data => receive(data.toString()));
            socket.on('close', () => this.fail());
            socket.on('error', () => this.fail());
        }
        else {
            const lines = createInterface({ input: child.stdout });
            this.send = (data, callback) => { child.stdin.write(data + '\n', error => callback?.(error ?? undefined)); };
            this.disposeTransport = () => lines.close();
            lines.on('line', receive);
            lines.on('close', () => this.fail());
        }
        child.on('error', () => this.fail());
        child.on('exit', () => this.fail());
        child.stdin?.on('error', () => this.fail());
    }
    static async connect(options = {}) {
        const launcher = codexLauncher();
        try {
            return await NativeControl.proxy(launcher);
        }
        catch (error) {
            if (!options.allowStdio)
                throw error;
            const child = spawn(launcher.command, [...launcher.args, 'app-server', '--stdio'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
            child.stderr?.resume();
            const client = new NativeControl(child, 'native-stdio-owner-queue', nativeFailureCode(error));
            try {
                await client.initialize();
                return client;
            }
            catch (failure) {
                client.close();
                throw failure;
            }
        }
    }
    static async proxy(launcher) {
        const child = spawn(launcher.command, [...launcher.args, 'app-server', 'proxy'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
        let failureCode = 'NATIVE_PROXY_UNAVAILABLE';
        child.stderr?.on('data', data => {
            const message = String(data);
            if (/10061|ECONNREFUSED|connection refused/i.test(message))
                failureCode = 'NATIVE_PROXY_REFUSED';
            else if (/10050|ENETDOWN/i.test(message))
                failureCode = 'NATIVE_PROXY_NETWORK_UNAVAILABLE';
            else if (/EACCES|EPERM|permission denied|access.*denied|os error (?:5|13)\b/i.test(message))
                failureCode = 'NATIVE_PROXY_PERMISSION_DENIED';
            else if (/ENOENT|os error 2\b|no such file/i.test(message))
                failureCode = 'NATIVE_PROXY_SOCKET_MISSING';
        });
        // proxy forwards raw WebSocket bytes, not JSONL. No network listener or credentials are created.
        const socket = new WebSocket('ws://localhost/', { perMessageDeflate: false, maxPayload: 4_194_304, handshakeTimeout: 10_000,
            createConnection: () => Duplex.from({ readable: child.stdout, writable: child.stdin }) });
        child.once('error', () => socket.terminate());
        try {
            await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', () => reject(new NativeControlError(failureCode))); });
            const client = new NativeControl(child, 'native-proxy', undefined, socket);
            await client.initialize();
            return client;
        }
        catch {
            socket.terminate();
            child.kill();
            throw new NativeControlError(failureCode);
        }
    }
    async initialize() {
        await this.request('initialize', { clientInfo: { name: 'work_handoff_local_wake', version: '0.4.0-beta.7' }, capabilities: { experimentalApi: true } });
        this.send(JSON.stringify({ method: 'initialized' }));
    }
    request(method, params) {
        if (!['initialize', 'account/rateLimits/read', 'thread/read', 'thread/turns/list', 'thread/queue/add', 'thread/queue/list'].includes(method))
            return Promise.reject(new Error('METHOD_NOT_ALLOWED'));
        if (this.closed)
            return Promise.reject(new NativeControlError('NATIVE_CONNECTION_CLOSED'));
        return new Promise((resolve, reject) => {
            const id = ++this.sequence;
            const timer = setTimeout(() => { this.pending.delete(id); reject(new NativeControlError('NATIVE_REQUEST_TIMEOUT')); }, 20_000);
            this.pending.set(id, { resolve, reject, timer });
            this.send(JSON.stringify({ id, method, ...(params === undefined ? {} : { params }) }), error => {
                if (error) {
                    clearTimeout(timer);
                    this.pending.delete(id);
                    reject(new NativeControlError('NATIVE_SEND_UNCERTAIN'));
                }
            });
        });
    }
    fail() { this.closed = true; for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new NativeControlError('NATIVE_CONNECTION_CLOSED'));
    } this.pending.clear(); }
    close() {
        this.fail();
        this.disposeTransport();
        this.child.stdin?.end();
        if (this.transport === 'native-proxy') {
            this.child.kill();
            return;
        }
        // Give the official stdio server time to release its own children and resources.
        const timer = setTimeout(() => { if (this.child.exitCode === null)
            this.child.kill(); }, 1500);
        timer.unref();
        this.child.once('exit', () => clearTimeout(timer));
    }
}
//# sourceMappingURL=native-control.js.map