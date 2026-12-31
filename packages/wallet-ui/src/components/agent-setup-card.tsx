"use client";

import { Bot, Check, ExternalLink, Link2, ShieldCheck } from "lucide-react";
import { useRef, useState, type ReactNode, type Ref } from "react";
import { useOptionalPlatformNavigation } from "../context/platform-adapter";
import { parsePairingInput, type ParsedPairingInput } from "../lib/agent-policy";
import { NON_PROSE_INPUT_PROPS } from "../lib/non-prose-input";
import type { CopyStatus } from "../lib/use-copy-to-clipboard";
import { CopyButton } from "./copy-button";
import { fluidButtonClassName } from "./fluid-button";
import { FormField, focusFirstInvalidField, useFormErrors } from "./form-field";
import { TechDetails } from "./tech-details";

const DEFAULT_INSTRUCTIONS_HREF = "/agent-setup/prompt.md";

export interface AgentSetupCardProps {
  promptText: string;
  promptTestId?: string;
  copyButtonTestId?: string;
  headingId?: string;
  headingRef?: Ref<HTMLHeadingElement>;
  title?: string;
  subtitle?: string;
  showInstructionsLink?: boolean;
  instructionsHref?: string;
  copyStatus?: CopyStatus;
  onCopy?: () => void;
  onCopySuccess?: () => void;
  onCopyError?: () => void;
  showPairingInput?: boolean;
  pairingInputId?: string;
  onSubmitPairing?: (parsed: ParsedPairingInput) => void;
  pairingSlot?: ReactNode;
}

export function AgentSetupCard({
  promptText,
  promptTestId = "agent-setup-prompt",
  copyButtonTestId,
  headingId,
  headingRef,
  title,
  subtitle,
  showInstructionsLink = false,
  instructionsHref,
  copyStatus,
  onCopy,
  onCopySuccess,
  onCopyError,
  showPairingInput = true,
  pairingInputId = "pairing-link-input",
  onSubmitPairing,
  pairingSlot,
}: AgentSetupCardProps) {
  const navigation = useOptionalPlatformNavigation();
  const [pairingInput, setPairingInput] = useState("");
  const { errors, setError, clearError } = useFormErrors<"pairingInput">();
  const pairingInputRef = useRef<HTMLInputElement>(null);

  const resolvedInstructionsHref =
    instructionsHref ?? (showInstructionsLink ? DEFAULT_INSTRUCTIONS_HREF : undefined);

  const canRenderBuiltInPairing =
    !pairingSlot && showPairingInput && (Boolean(onSubmitPairing) || Boolean(navigation));

  const handleOpenPairing = (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    const parsed = parsePairingInput(pairingInput);
    if (!parsed) {
      const message = "Paste a valid pairing link or session ID from your AI Assistant.";
      setError("pairingInput", message);
      focusFirstInvalidField(
        ["pairingInput"],
        { pairingInput: message },
        { pairingInput: pairingInputRef },
      );
      return;
    }
    clearError("pairingInput");
    if (onSubmitPairing) {
      onSubmitPairing(parsed);
    } else if (navigation) {
      navigation.push(navigation.pairingHref(parsed.id, parsed.code || undefined));
    }
  };

  return (
    <div className="min-w-0 space-y-4">
      {title && (
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-secondary-container text-on-secondary-container">
            <Bot className="h-4 w-4" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h2
              ref={headingRef}
              id={headingId}
              className="text-base font-semibold text-ink @sm/wallet:text-lg"
            >
              {title}
            </h2>
            {subtitle && <p className="text-xs text-muted">{subtitle}</p>}
          </div>
        </div>
      )}

      <div className="min-w-0 space-y-3 rounded-2xl border border-hairline bg-well p-4 @sm/wallet:p-5">
        <p className="text-xs text-muted">
          Copy this prompt and paste it into your AI Assistant. It will share a browser approval
          link so you can choose your Daily limit and Permissions before connecting.
        </p>

        <div className="flex min-w-0 flex-col gap-3 rounded-2xl border border-hairline bg-card p-3.5 @sm/wallet:flex-row @sm/wallet:items-center @sm/wallet:justify-between @sm/wallet:p-4">
          <code
            data-testid={promptTestId}
            className="min-w-0 flex-1 font-mono text-xs leading-relaxed text-primary wrap-anywhere"
            translate="no"
          >
            {promptText}
          </code>
          {onCopy ? (
            <CopyButton
              data-testid={copyButtonTestId}
              status={copyStatus}
              onCopy={onCopy}
              label="Copy prompt"
              copiedLabel="Copied prompt"
              errorLabel="Copy failed"
              iconClassName="h-3.5 w-3.5"
              className={fluidButtonClassName(
                "lg",
                "shrink-0 gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90",
              )}
            />
          ) : (
            <CopyButton
              data-testid={copyButtonTestId}
              text={promptText}
              onCopySuccess={onCopySuccess}
              onCopyError={onCopyError}
              label="Copy prompt"
              copiedLabel="Copied prompt"
              errorLabel="Copy failed"
              iconClassName="h-3.5 w-3.5"
              className={fluidButtonClassName(
                "lg",
                "shrink-0 gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90",
              )}
            />
          )}
        </div>

        {pairingSlot ??
          (canRenderBuiltInPairing ? (
            <form
              aria-labelledby={headingId}
              aria-label={headingId ? undefined : "Open assistant pairing link"}
              onSubmit={handleOpenPairing}
              noValidate
              data-testid="agent-setup-pairing-form"
              className="border-t border-hairline pt-3.5"
            >
              <FormField
                id={pairingInputId}
                label="Pairing link or session ID"
                srOnlyLabel
                error={errors.pairingInput}
                required
              >
                {(fieldProps) => (
                  <div className="flex flex-col gap-2 @sm/wallet:flex-row">
                    <input
                      {...fieldProps}
                      {...NON_PROSE_INPUT_PROPS}
                      ref={pairingInputRef}
                      name="pairingInput"
                      type="text"
                      value={pairingInput}
                      onChange={(e) => {
                        setPairingInput(e.target.value);
                        clearError("pairingInput");
                      }}
                      placeholder="Paste pairing link or session ID"
                      enterKeyHint="go"
                      className={`min-w-0 flex-1 rounded-2xl border bg-card px-3.5 py-2 font-mono text-xs text-ink placeholder:text-muted ${
                        errors.pairingInput ? "border-danger" : "border-input-border"
                      }`}
                    />
                    <button
                      type="submit"
                      className={fluidButtonClassName(
                        "md",
                        "shrink-0 gap-1.5 rounded-full bg-card px-4 text-xs font-semibold text-ink hover:bg-container-high",
                      )}
                    >
                      <Link2 className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                      Review pairing
                    </button>
                  </div>
                )}
              </FormField>
            </form>
          ) : null)}
      </div>

      <ol className="space-y-2.5 rounded-2xl border border-hairline bg-well p-4 text-xs text-muted">
        <li className="flex items-start gap-2.5">
          <Bot className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
          <span>
            <strong className="text-ink">1. Paste into your AI Assistant:</strong> your assistant
            starts a connection request and gives you an approval link.
          </span>
        </li>
        <li className="flex items-start gap-2.5">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
          <span>
            <strong className="text-ink">2. Review in Turq:</strong> open the link, check the
            confirmation code, and choose your Daily limit and Permissions.
          </span>
        </li>
        <li className="flex items-start gap-2.5">
          <Check className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
          <span>
            <strong className="text-ink">3. Stay in control:</strong> your AI Assistant connects
            automatically with scoped access, and your Recovery phrase never leaves this browser.
          </span>
        </li>
      </ol>

      <TechDetails label="Technical setup details" testId="agent-setup-tech-details">
        <div className="space-y-2.5">
          <p className="leading-relaxed">
            This setup prompt instructs your AI Assistant to read{" "}
            <code className="font-mono text-ink" translate="no">
              /agent-setup/prompt.md
            </code>
            , start a pairing session (
            <code className="font-mono text-ink" translate="no">
              pair_…
            </code>
            ), and configure Turq MCP automatically once you approve access.
          </p>
          {resolvedInstructionsHref && (
            <a
              href={resolvedInstructionsHref}
              target="_blank"
              rel="noopener noreferrer"
              className={fluidButtonClassName(
                "sm",
                "gap-1.5 rounded-full bg-card px-3.5 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high",
              )}
            >
              Read prompt.md
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          )}
        </div>
      </TechDetails>
    </div>
  );
}
