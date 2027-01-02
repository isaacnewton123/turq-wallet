"use client";

import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useSyncExternalStore } from "react";
import { AgentSetupCard } from "@turq/wallet-ui/agent-setup-card";
import { compactTextLinkClassName } from "@turq/wallet-ui/compact-target";
import { useWalletActions } from "@turq/wallet-ui/context/wallet-context";
import { ReviewCard } from "@turq/wallet-ui/review-card";
import { buildOneLineAgentPrompt } from "@turq/wallet-core/agent-setup-prompt";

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
        <AgentSetupCard
          promptText={promptText}
          promptTestId="agent-setup-overview-prompt"
          showInstructionsLink
          onCopySuccess={() =>
            announceNotice("success", "AI Assistant setup prompt copied.", { durationMs: 2400 })
          }
          onCopyError={() =>
            announceNotice("error", "Could not copy setup prompt. Select and copy it manually.")
          }
        />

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
