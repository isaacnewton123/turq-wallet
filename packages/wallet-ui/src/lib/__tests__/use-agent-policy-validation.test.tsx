import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFormErrors } from "../../components/form-field";
import { setupFakeDom, type FakeDomEnv } from "../../testing/dom-shim";
import type { TokenScope } from "../../types";
import { PER_TX_EXCEEDS_DAILY_ERROR, type AgentPolicyField } from "../agent-policy";
import {
  useAgentPolicyValidation,
  type UseAgentPolicyValidationResult,
} from "../use-agent-policy-validation";

function parseSimpleStroops(input: string): bigint {
  const trimmed = input.trim();
  if (!trimmed || !/^\d+(\.\d{1,7})?$/.test(trimmed)) {
    throw new Error(`Invalid XLM amount: "${input}"`);
  }
  const [whole, frac = ""] = trimmed.split(".");
  return BigInt(whole) * 10_000_000n + BigInt(frac.padEnd(7, "0"));
}

function formatSimpleError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

describe("useAgentPolicyValidation", () => {
  let dom: FakeDomEnv;
  let root: Root | null = null;

  beforeEach(() => {
    dom = setupFakeDom();
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    dom.cleanup();
  });

  function mountPolicyHook(initial?: {
    perTxXlm?: string;
    dailyXlm?: string;
    scopes?: readonly TokenScope[];
  }) {
    const parseSpy = vi.fn(parseSimpleStroops);
    const setErrorSpy = vi.fn<(field: AgentPolicyField, message: string) => void>();
    const clearErrorSpy = vi.fn<(field: AgentPolicyField) => void>();

    let latest!: {
      handlers: UseAgentPolicyValidationResult;
      perTxXlm: string;
      dailyXlm: string;
      errors: Partial<Record<"label" | AgentPolicyField, string>>;
      setPerTxXlmDirect: (value: string) => void;
      setDailyXlmDirect: (value: string) => void;
      setErrorDirect: (field: "label" | AgentPolicyField, message: string) => void;
    };

    function Harness() {
      const [perTxXlm, setPerTxXlm] = useState(initial?.perTxXlm ?? "25");
      const [dailyXlm, setDailyXlm] = useState(initial?.dailyXlm ?? "100");
      const scopes = initial?.scopes ?? ["read:balances"];
      const { errors, setError, clearError } = useFormErrors<"label" | AgentPolicyField>();

      const trackedSetError = (field: AgentPolicyField, message: string) => {
        setErrorSpy(field, message);
        setError(field, message);
      };
      const trackedClearError = (field: AgentPolicyField) => {
        clearErrorSpy(field);
        clearError(field);
      };

      const handlers = useAgentPolicyValidation({
        perTxXlm,
        dailyXlm,
        scopes,
        setPerTxXlm,
        setDailyXlm,
        setError: trackedSetError,
        clearError: trackedClearError,
        parseUnits7ToStroops: parseSpy,
        formatError: formatSimpleError,
      });

      latest = {
        handlers,
        perTxXlm,
        dailyXlm,
        errors,
        setPerTxXlmDirect: setPerTxXlm,
        setDailyXlmDirect: setDailyXlm,
        setErrorDirect: setError,
      };
      return null;
    }

    act(() => {
      root = createRoot(dom.container as unknown as Element);
      root.render(React.createElement(Harness));
    });

    return {
      get current() {
        return latest;
      },
      parseSpy,
      setErrorSpy,
      clearErrorSpy,
    };
  }

  it("skips blur validation while fields are untouched, including after programmatic updates", () => {
    const hook = mountPolicyHook({ perTxXlm: "abc", dailyXlm: "xyz" });

    act(() => {
      hook.current.handlers.onPerTxXlmBlur();
      hook.current.handlers.onDailyXlmBlur();
    });

    expect(hook.parseSpy).not.toHaveBeenCalled();
    expect(hook.setErrorSpy).not.toHaveBeenCalled();
    expect(hook.clearErrorSpy).not.toHaveBeenCalled();
    expect(hook.current.errors).toEqual({});

    // Programmatic initialization (e.g. from getPairingSession) must not mark fields dirty
    act(() => {
      hook.current.setPerTxXlmDirect("500");
      hook.current.setDailyXlmDirect("100");
    });
    act(() => {
      hook.current.handlers.onPerTxXlmBlur();
      hook.current.handlers.onDailyXlmBlur();
    });

    expect(hook.parseSpy).not.toHaveBeenCalled();
    expect(hook.setErrorSpy).not.toHaveBeenCalled();
    expect(hook.clearErrorSpy).not.toHaveBeenCalled();
    expect(hook.current.errors).toEqual({});
  });

  it("marks perTx dirty on user edit, clears error on change, and syncs or clears perTx error on blur", () => {
    const hook = mountPolicyHook({ perTxXlm: "25", dailyXlm: "100" });

    act(() => {
      hook.current.setErrorDirect("perTx", "Previous error");
    });
    expect(hook.current.errors.perTx).toBe("Previous error");

    // User edits perTx to exceed daily limit: value updates, error clears immediately
    act(() => {
      hook.current.handlers.onPerTxXlmChange("250");
    });
    expect(hook.current.perTxXlm).toBe("250");
    expect(hook.current.errors.perTx).toBeUndefined();
    expect(hook.clearErrorSpy).toHaveBeenCalledWith("perTx");

    // Daily is still untouched, so blurring daily skips validation
    act(() => {
      hook.current.handlers.onDailyXlmBlur();
    });
    expect(hook.parseSpy).not.toHaveBeenCalled();

    // Blurring dirty perTx validates and sets the exceeds-daily error
    act(() => {
      hook.current.handlers.onPerTxXlmBlur();
    });
    expect(hook.current.errors.perTx).toBe(PER_TX_EXCEEDS_DAILY_ERROR);
    expect(hook.setErrorSpy).toHaveBeenCalledWith("perTx", PER_TX_EXCEEDS_DAILY_ERROR);

    // Editing to a valid value and blurring clears perTx error
    act(() => {
      hook.current.handlers.onPerTxXlmChange("50");
    });
    hook.clearErrorSpy.mockClear();
    act(() => {
      hook.current.handlers.onPerTxXlmBlur();
    });
    expect(hook.current.errors.perTx).toBeUndefined();
    expect(hook.clearErrorSpy).toHaveBeenCalledWith("perTx");
  });

  it("marks daily dirty on user edit, clears error on change, and syncs or clears daily error on blur", () => {
    const hook = mountPolicyHook({ perTxXlm: "25", dailyXlm: "100" });

    act(() => {
      hook.current.handlers.onDailyXlmChange("not-a-number");
    });
    expect(hook.current.dailyXlm).toBe("not-a-number");
    expect(hook.clearErrorSpy).toHaveBeenCalledWith("daily");

    // perTx is still untouched, so blurring perTx skips validation
    act(() => {
      hook.current.handlers.onPerTxXlmBlur();
    });
    expect(hook.parseSpy).not.toHaveBeenCalled();

    // Blurring dirty daily validates and sets parse error on daily
    act(() => {
      hook.current.handlers.onDailyXlmBlur();
    });
    expect(hook.current.errors.daily).toBe('Invalid XLM amount: "not-a-number"');
    expect(hook.setErrorSpy).toHaveBeenCalledWith("daily", 'Invalid XLM amount: "not-a-number"');

    // Fixing daily and blurring clears daily error
    act(() => {
      hook.current.handlers.onDailyXlmChange("200");
    });
    hook.clearErrorSpy.mockClear();
    act(() => {
      hook.current.handlers.onDailyXlmBlur();
    });
    expect(hook.current.errors.daily).toBeUndefined();
    expect(hook.clearErrorSpy).toHaveBeenCalledWith("daily");
  });
});
