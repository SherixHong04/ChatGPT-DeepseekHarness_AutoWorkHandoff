/** Prefer the installed executable over an older npm wrapper elsewhere on PATH. */
export declare function codexLauncher(searchPath?: string): {
    command: string;
    args: string[];
};
export declare class NativeRpcError extends Error {
    readonly code: number;
    constructor(code: number);
}
export declare class NativeControlError extends Error {
    readonly code: string;
    constructor(code: string);
}
export declare function nativeFailureCode(error: unknown): string;
export interface ControlPort {
    readonly transport?: 'native-proxy' | 'native-stdio-owner-queue';
    readonly fallbackReason?: string | undefined;
    request(method: string, params?: unknown): Promise<any>;
    close(): void;
}
export declare class NativeControl implements ControlPort {
    private readonly child;
    readonly transport: NonNullable<ControlPort['transport']>;
    readonly fallbackReason?: string | undefined;
    private sequence;
    private closed;
    private readonly pending;
    private send;
    private disposeTransport;
    private constructor();
    static connect(options?: {
        allowStdio?: boolean;
    }): Promise<NativeControl>;
    private static proxy;
    private initialize;
    request(method: string, params?: unknown): Promise<any>;
    private fail;
    close(): void;
}
