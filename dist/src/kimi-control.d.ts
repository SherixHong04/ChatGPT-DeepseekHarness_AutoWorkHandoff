export interface KimiEndpoint {
    url: string;
    token: string;
    pid: number;
}
/** Only the Kimi-generated local control handle. Never load account keys, cookies or provider files. */
export declare function readKimiEndpoint(filename: string): KimiEndpoint;
export declare class KimiControl {
    private readonly ws;
    private seq;
    private pending;
    private constructor();
    static connect(filename: string): Promise<KimiControl>;
    request(method: string, params?: unknown): Promise<any>;
    private fail;
    close(): void;
}
