import type { Metadata } from "next";
import { Suspense } from "react";
import { AgentPairView } from "@turq/wallet-ui/views/agent-pair-view";

export const metadata: Metadata = {
  title: "Pair Assistant",
};

export function generateStaticParams() {
  return [{ pairingId: "pair_0" }];
}

export default function PairAgentPage() {
  return (
    <Suspense
      fallback={
        <main
          id="main-workspace"
          tabIndex={-1}
          className="flex min-h-screen items-center justify-center bg-surface p-4 text-ink"
        >
          <div className="mx-auto w-full max-w-[460px] rounded-3xl border border-hairline bg-card p-6 text-center text-sm text-muted">
            Loading assistant connection request…
          </div>
        </main>
      }
    >
      <AgentPairView />
    </Suspense>
  );
}
