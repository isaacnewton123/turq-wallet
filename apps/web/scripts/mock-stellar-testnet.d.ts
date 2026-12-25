export declare const STELLAR_TESTNET_PASSPHRASE: string;
export declare const NATIVE_XLM_SAC_TESTNET: string;
export declare const USDC_SAC_TESTNET: string;
export declare const EXPOSED_CLASSIC_G: string;
export declare const CORP_ISSUER_G: string;

export interface MockStellarTestnetOptions {
  port?: number;
  host?: string;
}

export interface MockStellarTestnetHandle {
  baseUrl: string;
  rpcUrl: string;
  friendbotUrl: string;
  exposedClassicG: string;
  corpIssuerG: string;
  resetLedgerForTesting: () => void;
  close: () => Promise<void>;
}

export declare function startMockStellarTestnet(
  options?: MockStellarTestnetOptions,
): Promise<MockStellarTestnetHandle>;
