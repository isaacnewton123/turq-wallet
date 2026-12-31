"use client";

import { Bot, Check, ExternalLink, ShieldCheck } from "lucide-react";
import type { ReactNode, Ref } from "react";
import { CopyButton } from "./copy-button";
import { fluidButtonClassName } from "./fluid-button";
import { TechDetails } from "./tech-details";
import type { CopyStatus } from "../lib/use-copy-to-clipboard";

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
  pairingSlot,
}: AgentSetupCardProps) {
  const resolvedInstructionsHref =
    instructionsHref ?? (showInstructionsLink ? DEFAULT_INSTRUCTIONS_HREF : undefined);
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

        {pairingSlot}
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
            <code className="font-mono text-ink">/agent-setup/prompt.md</code>, start a pairing
            session (<code className="font-mono text-ink">pair_…</code>), and configure Turq MCP
            automatically once you approve access.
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
