"use client";

import { ArrowLeft, Bot, Check, ExternalLink, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useSyncExternalStore } from "react";
import { compactTextLinkClassName } from "@turq/wallet-ui/compact-target";
import { CopyButton } from "@turq/wallet-ui/copy-button";
import { fluidButtonClassName } from "@turq/wallet-ui/primitives";
import { useWalletActions } from "@turq/wallet-ui/context/wallet-context";
import { ReviewCard } from "@turq/wallet-ui/review-card";
import { buildOneLineAgentPrompt } from "@/lib/agent-setup-prompt";

const emptySubscribe = () => () => {};

export default function AgentSetupOverviewPage() {
  const { announceNotice } = useWalletActions();

  const origin = useSyncExternalStore(
    emptySubscribe,
    () => window.location.origin,
    () => "http://localhost:3000",
  );
  const promptText = buildOneLineAgentPrompt(origin);

  return (
    <ReviewCard
      title="Connect any AI assistant in one step"
      subtitle="Paste the prompt below into Claude Code, Claude Desktop, Cursor, Windsurf, Codex, or OpenCode."
      maxWidthClass="max-w-[520px]"
    >
      <div className="space-y-4">
        <div className="space-y-2 rounded-2xl border border-hairline bg-well p-4">
          <p className="text-xs font-medium text-muted">One-line setup prompt</p>
          <p
            data-testid="agent-setup-overview-prompt"
            className="font-mono text-xs leading-relaxed text-primary wrap-anywhere"
          >
            {promptText}
          </p>
          <div className="flex flex-wrap items-center gap-2 pt-2">
            <CopyButton
              text={promptText}
              label="Copy prompt"
              copiedLabel="Copied prompt"
              errorLabel="Copy failed"
              iconClassName="h-3.5 w-3.5"
              onCopySuccess={() =>
                announceNotice("success", "Agent setup prompt copied.", { durationMs: 2400 })
              }
              onCopyError={() =>
                announceNotice(
                  "error",
                  "Could not copy agent setup prompt. Select and copy it manually.",
                )
              }
              className={fluidButtonClassName(
                "md",
                "gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90",
              )}
            />
            <a
              href="/agent-setup/prompt.md"
              target="_blank"
              rel="noopener noreferrer"
              className={fluidButtonClassName(
                "md",
                "gap-1.5 rounded-full bg-card px-4 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-container-high",
              )}
            >
              Read prompt.md
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          </div>
        </div>

        <ol className="space-y-2.5 rounded-2xl border border-hairline bg-well p-4 text-xs text-muted">
          <li className="flex items-start gap-2.5">
            <Bot className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            <span>
              <strong className="text-ink">1. Paste into your assistant:</strong> your AI fetches{" "}
              <code className="font-mono text-ink">/agent-setup/prompt.md</code> and starts a
              pairing session.
            </span>
          </li>
          <li className="flex items-start gap-2.5">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            <span>
              <strong className="text-ink">2. Sign in with Turq:</strong> open the approval link,
              verify the pairing code, and set spending caps in your browser.
            </span>
          </li>
          <li className="flex items-start gap-2.5">
            <Check className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
            <span>
              <strong className="text-ink">3. Zero manual tokens:</strong> your assistant receives a
              scoped key once and configures MCP automatically.
            </span>
          </li>
        </ol>

        <div className="pt-1">
          <Link
            href="/agents"
            className={compactTextLinkClassName(
              "gap-1.5 text-xs font-semibold text-primary hover:underline",
            )}
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Back to AI Assistants
          </Link>
        </div>
      </div>
    </ReviewCard>
  );
}
