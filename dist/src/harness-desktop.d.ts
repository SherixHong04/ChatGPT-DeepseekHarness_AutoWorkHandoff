import type { ChatPolicy } from './harness-chats.js';
export declare function harnessDesktopPath(value: unknown): string;
declare function launchDesktop(executable: string): Promise<void>;
/** The desktop bridge is ready only while the local host process is alive. */
export declare class HarnessDesktop {
    private readonly executable;
    private readonly policy;
    private readonly launch;
    private readonly timeoutMs;
    private startup;
    constructor(executable: string, policy: ChatPolicy, launch?: typeof launchDesktop, timeoutMs?: number);
    isReady(): boolean;
    ensureReady(signal?: AbortSignal): Promise<void>;
    private start;
}
export {};
