"use client";

import { Eye, EyeOff } from "lucide-react";
import { useState, type ComponentProps } from "react";
import { NON_PROSE_INPUT_PROPS } from "../lib/non-prose-input";

export interface PasswordInputProps extends Omit<
  ComponentProps<"input">,
  "type" | "name" | "autoComplete"
> {
  name: string;
  autoComplete: "current-password" | "new-password" | (string & {});
  minLength?: number;
  enterKeyHint?: ComponentProps<"input">["enterKeyHint"];
  wrapperClassName?: string;
  showLabel?: string;
}

export function PasswordInput({
  name,
  autoComplete,
  minLength,
  enterKeyHint,
  className = "",
  wrapperClassName = "",
  showLabel = "Show password",
  disabled,
  ...props
}: PasswordInputProps) {
  const [visible, setVisible] = useState(false);

  return (
    <div className={`relative flex items-center ${wrapperClassName}`.trim()}>
      <input
        {...NON_PROSE_INPUT_PROPS}
        {...props}
        type={visible ? "text" : "password"}
        name={name}
        autoComplete={autoComplete}
        minLength={minLength}
        enterKeyHint={enterKeyHint}
        disabled={disabled}
        className={`${className} pr-10 pointer-coarse:min-h-11 pointer-coarse:pr-14`.trim()}
      />
      <button
        type="button"
        onClick={() => setVisible((prev) => !prev)}
        disabled={disabled}
        aria-pressed={visible}
        aria-label={showLabel}
        className="absolute right-2 pointer-coarse:right-1 inline-flex h-8 w-8 items-center justify-center rounded-full touch-target-24 text-muted transition-colors duration-150 hover:bg-container-high hover:text-ink disabled:opacity-40"
      >
        {visible ? (
          <EyeOff className="h-4 w-4" aria-hidden="true" />
        ) : (
          <Eye className="h-4 w-4" aria-hidden="true" />
        )}
      </button>
    </div>
  );
}
