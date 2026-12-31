import type { FieldErrors } from "../components/form-field";
import type { TokenScope } from "../types";

export interface AgentScopeOption {
  readonly scope: TokenScope;
  readonly label: string;
}

export interface AgentExpirationOption {
  readonly label: string;
  readonly seconds: number;
}

export const ALL_SCOPES: readonly AgentScopeOption[] = [
  { scope: "read:balances", label: "View balances" },
  { scope: "read:policy", label: "View limits" },
  { scope: "read:audit", label: "Check classic accounts" },
  { scope: "read:dapps", label: "Browse apps" },
  { scope: "read:activity", label: "View activity" },
  { scope: "propose:transfer", label: "Propose transfers" },
  { scope: "propose:contract_call", label: "Propose app actions" },
];

export const EXPIRATION_OPTIONS: readonly AgentExpirationOption[] = [
  { label: "1 hour", seconds: 3600 },
  { label: "24 hours", seconds: 86_400 },
  { label: "7 days", seconds: 604_800 },
  { label: "30 days", seconds: 2_592_000 },
] as const;

export const PER_TX_EXCEEDS_DAILY_ERROR = "Max per request cannot be higher than the daily limit.";
export const DEFAULT_EMPTY_SCOPES_ERROR = "Select at least one permission.";

export type AgentPolicyField = "perTx" | "daily" | "scopes";

export function toggleAgentScope(current: readonly TokenScope[], scope: TokenScope): TokenScope[] {
  return current.includes(scope) ? current.filter((item) => item !== scope) : [...current, scope];
}

export interface ValidateAgentPolicyInput {
  perTxXlm: string;
  dailyXlm: string;
  scopes: readonly TokenScope[];
  parseUnits7ToStroops: (input: string) => bigint;
  formatError: (err: unknown) => string;
  emptyScopesError?: string;
}

export type ValidateAgentPolicyResult =
  | {
      ok: true;
      perTxStroops: bigint;
      dailyStroops: bigint;
      errors: FieldErrors<AgentPolicyField>;
    }
  | {
      ok: false;
      perTxStroops: bigint | null;
      dailyStroops: bigint | null;
      errors: FieldErrors<AgentPolicyField>;
    };

export function validateAgentPolicy({
  perTxXlm,
  dailyXlm,
  scopes,
  parseUnits7ToStroops,
  formatError,
  emptyScopesError = DEFAULT_EMPTY_SCOPES_ERROR,
}: ValidateAgentPolicyInput): ValidateAgentPolicyResult {
  const errors: FieldErrors<AgentPolicyField> = {};

  let perTxStroops: bigint | null = null;
  try {
    perTxStroops = parseUnits7ToStroops(perTxXlm);
  } catch (err) {
    errors.perTx = formatError(err);
  }

  let dailyStroops: bigint | null = null;
  try {
    dailyStroops = parseUnits7ToStroops(dailyXlm);
  } catch (err) {
    errors.daily = formatError(err);
  }

  if (perTxStroops !== null && dailyStroops !== null && perTxStroops > dailyStroops) {
    errors.perTx = PER_TX_EXCEEDS_DAILY_ERROR;
  }

  if (scopes.length === 0) {
    errors.scopes = emptyScopesError;
  }

  if (Object.keys(errors).length > 0 || perTxStroops === null || dailyStroops === null) {
    return {
      ok: false,
      perTxStroops,
      dailyStroops,
      errors,
    };
  }

  return {
    ok: true,
    perTxStroops,
    dailyStroops,
    errors,
  };
}
