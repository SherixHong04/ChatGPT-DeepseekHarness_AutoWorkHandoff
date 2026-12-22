import type { ChatOperation, ChatPolicy, ChatPort, ChatState } from './harness-chats.js';
import type { RunRequest, RunState } from './managed-session.js';
type Paths = Pick<ChatPolicy, 'workspaceRoot' | 'queueRoot'>;
type Host = Paths & {
    server: string;
    runtime: string;
};
export declare const protocol = "work-handoff-antigravity-v2";
export declare function geminiReady(p?: Paths): boolean;
export declare class Antigravity implements ChatPort {
    private readonly p;
    constructor(p: ChatPolicy);
    call(value: ChatOperation): Promise<ChatState | {
        nativeConversationId: string;
        model: string;
        sessionId: string;
        workspaceId: string;
        title: string;
        sequence: number;
        active: boolean;
        archived: boolean;
    }>;
}
export declare function geminiPort(p: ChatPolicy, input: RunRequest): Promise<RunState>;
export declare function consume(p: Host, id: string, invoke?: (args: string[]) => Promise<string>): Promise<void>;
export declare function serve(p: Host): NodeJS.Timeout;
interface Event {
    conversationId: string;
    rootConversationId?: string;
    hookEventName: string;
    modelName?: string;
    lastUserInput?: string;
    fullyIdle?: boolean;
    terminationReason?: string;
}
export declare function observeEvent(p: Paths, e: Event): void;
export {};
