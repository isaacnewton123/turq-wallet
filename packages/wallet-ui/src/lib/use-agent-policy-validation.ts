"use client";

import { useCallback, useState } from "react";
import type { TokenScope } from "../types";
import { validateAgentPolicy, type AgentPolicyField } from "./agent-policy";

export interface UseAgentPolicyValidationOptions {
  perTxXlm: string;
  dailyXlm: string;
  scopes: readonly TokenScope[];
  setPerTxXlm: (value: string) => void;
  setDailyXlm: (value: string) => void;
  setError: (field: AgentPolicyField, message: string) => void;
  clearError: (field: AgentPolicyField) => void;
  parseUnits7ToStroops: (input: string) => bigint;
  formatError: (err: unknown) => string;
}

export interface UseAgentPolicyValidationResult {
  onPerTxXlmChange: (value: string) => void;
  onPerTxXlmBlur: () => void;
  onDailyXlmChange: (value: string) => void;
  onDailyXlmBlur: () => void;
}

export function useAgentPolicyValidation({
  perTxXlm,
  dailyXlm,
  scopes,
  setPerTxXlm,
  setDailyXlm,
  setError,
  clearError,
  parseUnits7ToStroops,
  formatError,
}: UseAgentPolicyValidationOptions): UseAgentPolicyValidationResult {
  const [perTxDirty, setPerTxDirty] = useState(false);
  const [dailyDirty, setDailyDirty] = useState(false);

  const onPerTxXlmChange = useCallback(
    (value: string) => {
      setPerTxXlm(value);
      setPerTxDirty(true);
      clearError("perTx");
    },
    [clearError, setPerTxXlm],
  );

  const onPerTxXlmBlur = useCallback(() => {
    if (!perTxDirty) return;
    const policy = validateAgentPolicy({
      perTxXlm,
      dailyXlm,
      scopes,
      parseUnits7ToStroops,
      formatError,
    });
    if (policy.errors.perTx) {
      setError("perTx", policy.errors.perTx);
    } else {
      clearError("perTx");
    }
  }, [
    clearError,
    dailyXlm,
    formatError,
    parseUnits7ToStroops,
    perTxDirty,
    perTxXlm,
    scopes,
    setError,
  ]);

  const onDailyXlmChange = useCallback(
    (value: string) => {
      setDailyXlm(value);
      setDailyDirty(true);
      clearError("daily");
    },
    [clearError, setDailyXlm],
  );

  const onDailyXlmBlur = useCallback(() => {
    if (!dailyDirty) return;
    const policy = validateAgentPolicy({
      perTxXlm,
      dailyXlm,
      scopes,
      parseUnits7ToStroops,
      formatError,
    });
    if (policy.errors.daily) {
      setError("daily", policy.errors.daily);
    } else {
      clearError("daily");
    }
  }, [
    clearError,
    dailyDirty,
    dailyXlm,
    formatError,
    parseUnits7ToStroops,
    perTxXlm,
    scopes,
    setError,
  ]);

  return {
    onPerTxXlmChange,
    onPerTxXlmBlur,
    onDailyXlmChange,
    onDailyXlmBlur,
  };
}
