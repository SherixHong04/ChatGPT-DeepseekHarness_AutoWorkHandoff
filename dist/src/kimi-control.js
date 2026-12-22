import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import { HandoffError, record, requireCondition, text } from './contracts.js';
import { checkedRoot, resourcePath } from './packet.js';
/** Only the Kimi-generated local control handle. Never load account keys, cookies or provider files. */
export function readKimiEndpoint(filename) {
    const file = resourcePath(checkedRoot(path.dirname(filename)), path.basename(filename), false);
    requireCondition(fs.existsSync(file), 'KIMI_CONNECTION_NOT_PUBLISHED', 'Kimi尚未发布已授权的本机连接，保留任务，不改走其他模型。');
    requireCondition(fs.statSync(file).size < 16_384, 'INVALID_KIMI_ENDPOINT', 'Kimi连接文件格式不正确。');
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    requireCondition(raw.schemaVersion === 1 && raw.ownerId === 'work-handoff-kimi-local', 'KIMI_ENDPOINT_OWNER_MISMATCH', 'Kimi本机连接来源不匹配。');
    const url = new URL(text(raw.url, 'Kimi本地地址', 2048));
    requireCondition(url.protocol === 'ws:' && url.hostname === '127.0.0.1' && url.pathname === '/control'
        && !url.username && !url.password && !url.search && !url.hash && Number(url.port) > 0, 'KIMI_ENDPOINT_NOT_LOCAL', '只连接经过认证的本机Kimi控制端口。');
    requireCondition(Number.isSafeInteger(raw.pid) && raw.pid > 0 && raw.auth?.mode === 'token' && typeof raw.auth.token === 'string' && raw.auth.token.length >= 16, 'INVALID_KIMI_ENDPOINT', 'Kimi连接缺少明确的进程和认证信息。');
    return { url: url.toString(), token: raw.auth.token, pid: raw.pid };
}
export class KimiControl {
    ws;
    seq = 0;
    pending = new Map();
    constructor(ws) {
        this.ws = ws;
        ws.on('message', b => {
            let r;
            try {
                r = JSON.parse(String(b));
            }
            catch {
                this.close();
                return;
            }
            const p = this.pending.get(r.id);
            if (!p)
                return;
            clearTimeout(p.timer);
            this.pending.delete(r.id);
            r.error ? p.reject(new HandoffError('KIMI_RPC_REJECTED', 'Kimi拒绝该控制请求，保留现场核实。')) : p.resolve(r.result);
        });
        ws.on('close', () => this.fail());
        ws.on('error', () => this.fail());
    }
    static async connect(filename) {
        const endpoint = readKimiEndpoint(filename);
        const ws = new WebSocket(endpoint.url, { headers: { Authorization: 'Bearer ' + endpoint.token }, handshakeTimeout: 5000, maxPayload: 4_194_304 });
        try {
            await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', () => reject(new Error('KIMI_CONNECTION_FAILED'))); });
        }
        catch {
            ws.terminate();
            throw new HandoffError('KIMI_AUTHENTICATED_CONNECTION_FAILED', '无法认证连接当前Kimi，请核对正常桌面端状态。');
        }
        return new KimiControl(ws);
    }
    request(method, params = {}) {
        // Start with harmless readiness only. Model-start methods stay unavailable until a real desktop
        // connection establishes the installed version's execution/receipt contract.
        requireCondition(method === 'health', 'KIMI_METHOD_NOT_VALIDATED', 'Kimi执行接口尚未通过真实版本核对，不能派发模型任务。');
        record(params, [], 'Kimi只读就绪查询');
        return new Promise((resolve, reject) => {
            const id = ++this.seq, timer = setTimeout(() => { this.pending.delete(id); reject(new HandoffError('KIMI_RPC_TIMEOUT', 'Kimi本机查询未确认，保留现场。')); }, 10_000);
            this.pending.set(id, { resolve, reject, timer });
            this.ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }), error => { if (error) {
                clearTimeout(timer);
                this.pending.delete(id);
                reject(new HandoffError('KIMI_SEND_UNCERTAIN', 'Kimi发送结果未知，不自动重发。'));
            } });
        });
    }
    fail() { for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new HandoffError('KIMI_CONNECTION_CLOSED', 'Kimi连接已断开，保留现场。'));
    } this.pending.clear(); }
    close() { this.fail(); this.ws.terminate(); }
}
//# sourceMappingURL=kimi-control.js.map