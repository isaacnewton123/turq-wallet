import type { Metadata } from "next";
import { Suspense } from "react";
import { AgentPairView } from "@/components/views/agent-pair-view";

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
        <div className="mx-auto w-full max-w-[460px] rounded-3xl border border-hairline bg-card p-6 text-center text-sm text-muted">
          Loading assistant connection request…
        </div>
      }
    >
      <AgentPairView />
    </Suspense>
  );
}
