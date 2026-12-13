/** Types for server/self-signed.mjs, which src/lib/tls.ts imports. */
export declare function ipBytes(ip: string): Buffer;
export declare function makeSelfSignedPem(names: string[], opts?: { days?: number; org?: string }): { cert: string; key: string };
