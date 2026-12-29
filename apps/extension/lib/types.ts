export type ExtensionSurface = "popup" | "sidepanel" | "tab" | "confirm";

export type TokenScope =
  | "read:balances"
  | "read:policy"
  | "read:audit"
  | "read:dapps"
  | "read:activity"
  | "propose:transfer"
  | "propose:contract_call";

export type ApprovalKind = "transfer" | "contract_call";

export type ApprovalStatus =
  | "PENDING_APPROVAL"
  | "SUBMITTING"
  | "APPROVED_SETTLED"
  | "REJECTED"
  | "EXPIRED"
  | "FAILED_ONCHAIN"
  | "CANCELLED_BY_FREEZE";

export type RiskFlag =
  | "NEW_RECIPIENT"
  | "UNVERIFIED_CONTRACT"
  | "LARGE_AMOUNT"
  | "HIGH_DAILY_UTILIZATION"
  | "REGULATED_ASSET_FLAG";

export type ExposureTier =
  | "EXPOSED_ACTIVE_ED25519"
  | "EXPOSED_MULTISIG_ED25519"
  | "DORMANT_STRKEY_PUBLIC"
  | "LOCKED_ISSUER_OR_CONTRACT_MANAGED"
  | "UNFUNDED";

export interface BalanceEntry {
  asset: string;
  sac_address: string;
  amount_stroops: string;
  display: string;
}

export interface HealthResponse {
  status: string;
  network: string;
  rpc_healthy: boolean;
  protocol_version: number | null;
  latest_ledger: number | null;
  relayer_address: string;
  relayer_balance_stroops: string | null;
  factory_contract_id: string | null;
  pulse_contract_id: string | null;
}

export interface DeployAccountResponse {
  c_address: string;
  deployed: boolean;
  already_deployed: boolean;
  tx_hash: string | null;
  factory_contract_id: string;
}

export interface FundAccountResponse {
  c_address: string;
  asset_sac: string;
  amount_stroops: string;
  tx_hash: string;
  ledger: number;
}

export interface AccountInfoResponse {
  c_address: string;
  network: string;
  deployed: boolean;
  is_frozen: boolean;
  ml_dsa_public_key_hex: string | null;
  max_per_tx_stroops: string | null;
  balances: BalanceEntry[];
}

export interface SponsorTxResponse {
  tx_hash: string;
  status: string;
  ledger: number;
  fee_stroops: number;
  stellar_lab_url: string;
}

export interface AssetFlags {
  auth_required: boolean;
  auth_revocable: boolean;
  auth_clawback_enabled: boolean;
  auth_immutable: boolean;
}

export interface AssetAuditEntry {
  code: string;
  issuer: string;
  sac_address: string;
  sac_deployed: boolean;
  balance_stroops: string;
  migratable_stroops: string;
  flags: AssetFlags;
  trustline_authorized: boolean;
  blocking_reasons: string[];
}

export interface ClassicAuditReport {
  g_address: string;
  network: string;
  exposure_tier: ExposureTier;
  quantum_vulnerable: boolean;
  master_key_weight: number;
  thresholds: { low: number; med: number; high: number };
  ed25519_signers_count: number;
  outbound_tx_count_sampled: number;
  xlm_balance_stroops: string;
  xlm_reserve_stroops: string;
  xlm_migratable_stroops: string;
  assets: AssetAuditEntry[];
  recommended_action: string;
}

export interface DappArgSpec {
  name: string;
  type: string;
  autofill?: string | null;
  default?: string | null;
  unit?: string | null;
}

export interface DappMethodSpec {
  name: string;
  description: string;
  args: DappArgSpec[];
}

export interface DappEntry {
  id: string;
  name: string;
  category: "defi" | "payments" | "oracles" | "rwa" | "agentic";
  tagline: string;
  network: string;
  contract_id: string | null;
  live_on_testnet: boolean;
  verified: boolean;
  explorer_url: string;
  app_url?: string | null;
  methods: DappMethodSpec[];
}

export interface ScopedTokenSummary {
  token_id: string;
  c_address: string;
  label: string;
  scopes: TokenScope[];
  per_tx_limit_stroops: string;
  daily_limit_stroops: string;
  daily_spent_or_pending_stroops: string;
  allowed_recipients: string[];
  allowed_contracts: string[];
  expires_at: string;
  revoked_at: string | null;
  created_at: string;
}

export interface CreateTokenInput {
  c_address: string;
  label: string;
  scopes: TokenScope[];
  per_tx_limit_stroops: string;
  daily_limit_stroops: string;
  allowed_recipients: string[];
  allowed_contracts: string[];
  ttl_seconds: number;
}

export interface CreateTokenResponse {
  token: ScopedTokenSummary;
  raw_token: string;
}

export interface ApprovalRecord {
  approval_id: string;
  c_address: string;
  token_id: string;
  kind: ApprovalKind;
  status: ApprovalStatus;
  asset_or_contract: string;
  method: string;
  recipient: string | null;
  amount_stroops: string;
  args_json: unknown;
  unsigned_xdr: string;
  risk_flags: RiskFlag[];
  summary: string;
  tx_hash: string | null;
  error_message: string | null;
  expires_at: string;
  created_at: string;
  updated_at: string;
}

export interface ApprovalItemResponse extends ApprovalRecord {
  ml_dsa_pk_hex: string;
  network_passphrase: string;
}

export interface ApprovalSseEvent {
  c_address: string;
  approval_id: string;
  status: ApprovalStatus;
  summary: string;
  tx_hash: string | null;
  risk_flags: RiskFlag[];
  timestamp: string;
}

export type WalletActivityKind = "transfer" | "faucet" | "contract_call" | "deploy" | "policy";

export type ActivityDirection = "in" | "out" | "self";

export type ActivitySource = "on_chain" | "ai_assistant" | "faucet";

export interface WalletActivityItem {
  id: string;
  kind: WalletActivityKind;
  direction: ActivityDirection;
  source: ActivitySource;
  status: ApprovalStatus;
  summary: string;
  amount_stroops: string;
  asset_sac: string | null;
  symbol: string | null;
  contract_id: string | null;
  method: string | null;
  counterparty: string | null;
  tx_hash: string | null;
  ledger: number | null;
  approval_id: string | null;
  on_chain: boolean;
  created_at: string;
}

export interface AccountActivityResponse {
  c_address: string;
  items: WalletActivityItem[];
}

export interface PublicWalletIdentity {
  c_address: string;
  public_key_hex: string;
  public_key_sha256_hex: string;
  deploy_salt_hex: string;
  factory_contract_id?: string;
}

export type PairingStatus = "PENDING" | "APPROVED" | "CLAIMED" | "REJECTED" | "EXPIRED";

export interface PairingSessionPublic {
  pairing_id: string;
  user_code: string;
  client_name: string;
  client_type: string | null;
  requested_scopes: TokenScope[];
  requested_per_tx_limit_stroops: string;
  requested_daily_limit_stroops: string;
  requested_ttl_seconds: number;
  status: PairingStatus;
  c_address: string | null;
  token_id: string | null;
  rejection_reason: string | null;
  expires_at: string;
  created_at: string;
  updated_at: string;
}

export interface ApprovePairingInput {
  c_address: string;
  label?: string;
  scopes: TokenScope[];
  per_tx_limit_stroops: string;
  daily_limit_stroops: string;
  allowed_recipients: string[];
  allowed_contracts: string[];
  ttl_seconds: number;
}

export interface ApprovePairingResponse {
  pairing: PairingSessionPublic;
  token: ScopedTokenSummary;
}

export interface RuntimeEndpointConfig {
  apiUrl: string;
  rpcUrl: string;
  webAppUrl: string;
}

export interface ConnectedSiteRecord {
  origin: string;
  appName?: string;
  cAddress: string;
  connectedAt: string;
}

export type DappRpcMethod =
  | "turq:is_connected"
  | "turq:get_network"
  | "turq:get_account"
  | "turq:disconnect"
  | "turq:connect"
  | "turq:sign_message"
  | "turq:sign_auth_entry"
  | "turq:sign_transaction";

export interface DappApprovalParams {
  appName?: string;
  onlyIfTrusted?: boolean;
  message?: string;
  preimageXdr?: string;
  unsignedXdr?: string;
  networkPassphrase?: string;
  summary?: string;
}

export interface PendingDappApproval {
  reqId: string;
  origin: string;
  method: "turq:connect" | "turq:sign_message" | "turq:sign_auth_entry" | "turq:sign_transaction";
  params: DappApprovalParams;
  createdAt: string;
  expiresAt: number;
  tabId?: number;
  windowId?: number;
}

export interface OnboardingDraft {
  step: 1 | 2 | 3;
  flow: "create" | "import";
  generatedMnemonic: string;
  restorePhrase: string;
  backedUp: boolean;
}
