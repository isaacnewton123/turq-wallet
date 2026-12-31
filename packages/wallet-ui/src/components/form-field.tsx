"use client";

import { AlertCircle } from "lucide-react";
import { useCallback, useId, useState, type ReactNode, type RefObject } from "react";

export type FieldErrors<TField extends string> = Partial<Record<TField, string>>;

export interface FormFieldControlProps {
  id: string;
  "aria-invalid": boolean;
  "aria-describedby"?: string;
  required?: boolean;
}

export interface FormFieldProps {
  id?: string;
  label: ReactNode;
  labelTrailing?: ReactNode;
  srOnlyLabel?: boolean;
  hint?: ReactNode;
  error?: string | null;
  required?: boolean;
  className?: string;
  labelClassName?: string;
  errorClassName?: string;
  children: (fieldProps: FormFieldControlProps) => ReactNode;
}

export function FormField({
  id,
  label,
  labelTrailing,
  srOnlyLabel = false,
  hint,
  error,
  required,
  className = "min-w-0",
  labelClassName = "block text-xs font-medium text-ink",
  errorClassName = "mt-1.5 text-xs text-danger",
  children,
}: FormFieldProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const hintId = `${inputId}-hint`;
  const errorId = `${inputId}-error`;

  const describedBy =
    [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined;

  const fieldProps: FormFieldControlProps = {
    id: inputId,
    "aria-invalid": Boolean(error),
    ...(describedBy ? { "aria-describedby": describedBy } : {}),
    ...(required ? { required: true } : {}),
  };

  return (
    <div className={className}>
      {srOnlyLabel ? (
        <label htmlFor={inputId} className="sr-only">
          {label}
        </label>
      ) : labelTrailing ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor={inputId} className={labelClassName}>
            {label}
          </label>
          {labelTrailing}
        </div>
      ) : (
        <label htmlFor={inputId} className={labelClassName}>
          {label}
        </label>
      )}

      {hint && (
        <p id={hintId} className="mt-1 text-xs text-muted">
          {hint}
        </p>
      )}

      {children(fieldProps)}

      {error && (
        <p id={errorId} className={`flex items-start gap-1.5 ${errorClassName}`}>
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </p>
      )}
    </div>
  );
}

export interface FieldsetGroupProps {
  id?: string;
  legend: ReactNode;
  hint?: ReactNode;
  error?: string | null;
  className?: string;
  legendClassName?: string;
  contentClassName?: string;
  errorClassName?: string;
  children: ReactNode;
}

export function FieldsetGroup({
  id,
  legend,
  hint,
  error,
  className = "",
  legendClassName = "block text-xs font-medium text-ink",
  contentClassName = "mt-2 flex flex-wrap gap-2",
  errorClassName = "mt-1.5 text-xs text-danger",
  children,
}: FieldsetGroupProps) {
  const generatedId = useId();
  const groupId = id ?? generatedId;
  const hintId = `${groupId}-hint`;
  const errorId = `${groupId}-error`;

  const describedBy =
    [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined;

  return (
    <fieldset
      id={id}
      aria-describedby={describedBy}
      className={`m-0 min-w-0 border-0 p-0 ${className}`.trim()}
    >
      <legend className={legendClassName}>{legend}</legend>

      {hint && (
        <p id={hintId} className="mt-1 text-xs text-muted">
          {hint}
        </p>
      )}

      <div className={contentClassName}>{children}</div>

      {error && (
        <p id={errorId} className={`flex items-start gap-1.5 ${errorClassName}`}>
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </p>
      )}
    </fieldset>
  );
}

export function useFormErrors<TField extends string>() {
  const [errors, setErrorsState] = useState<FieldErrors<TField>>({});

  const setError = useCallback((field: TField, message: string) => {
    setErrorsState((prev) => ({ ...prev, [field]: message }));
  }, []);

  const setErrors = useCallback((next: FieldErrors<TField>) => {
    setErrorsState(next);
  }, []);

  const clearError = useCallback((field: TField) => {
    setErrorsState((prev) => {
      if (!(field in prev)) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  }, []);

  const clearAllErrors = useCallback(() => {
    setErrorsState({});
  }, []);

  return {
    errors,
    setError,
    setErrors,
    clearError,
    clearAllErrors,
    hasErrors: Object.keys(errors).length > 0,
  };
}

export function focusFirstInvalidField<TField extends string>(
  order: readonly TField[],
  errors: FieldErrors<TField>,
  refs: Partial<Record<TField, RefObject<HTMLElement | null>>>,
): TField | null {
  for (const field of order) {
    if (errors[field]) {
      refs[field]?.current?.focus();
      return field;
    }
  }
  return null;
}
