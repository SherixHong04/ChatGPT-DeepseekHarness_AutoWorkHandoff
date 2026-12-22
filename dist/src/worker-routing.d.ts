import type { ToolStore } from './tool-store.js';
import type { ChatPolicy } from './harness-chats.js';
export type WorkerProvider = 'harness' | 'kimi' | 'antigravity';
export interface WorkerRouting {
    defaultProvider: 'harness' | 'kimi';
    antigravity?: {
        chatManagement: ChatPolicy;
    };
    kimi?: {
        endpointHandleFile: string;
        chatManagement: ChatPolicy;
    };
}
export interface WorkerAssignment {
    taskId: string;
    conversationId: string;
    provider: WorkerProvider;
}
export declare function workerRouting(value: unknown): WorkerRouting;
export declare function assignment(store: ToolStore, taskId: string, conversationId: string): WorkerAssignment;
export declare function workerReadiness(routing?: WorkerRouting): {
    defaultProvider: "harness" | "kimi";
    automaticFallback: boolean;
    antigravity: {
        configured: boolean;
        ready: boolean;
        protocol: string;
        manualArchive: boolean;
    };
    kimi: {
        configured: boolean;
        connectionFilePresent: boolean;
        protocol: string;
        actualDispatchVerified: boolean;
    };
};
