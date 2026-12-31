import type { ChildProcess } from "node:child_process";

export declare const REPO_ROOT: string;
export declare const SERVER_BIN: string;
export declare const WASM_ARTIFACTS_DIR: string;

export interface MockStellarEndpoints {
  baseUrl: string;
  rpcUrl: string;
  friendbotUrl: string;
}

export interface StartTurqServerOptions {
  tmpDirPrefix: string;
  dbFilename: string;
  walletWebUrl: string;
  mockStellar: MockStellarEndpoints;
  signal?: AbortSignal;
}

export interface TurqServerHandle {
  apiUrl: string;
  port: number;
  tmpDir: string;
  process: ChildProcess;
  stop: () => Promise<void>;
}

export declare function getFreePort(): Promise<number>;

export declare function waitForServerHealth(apiUrl: string, signal?: AbortSignal): Promise<void>;

export declare function stopProcess(proc: ChildProcess | undefined): Promise<void>;

export declare function ensureTurqServerBinary(): void;

export declare function startTurqServer(options: StartTurqServerOptions): Promise<TurqServerHandle>;
