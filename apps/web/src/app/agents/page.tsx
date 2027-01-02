import type { Metadata } from "next";
import { Suspense } from "react";
import { WALLET_ROUTE_TITLES } from "@turq/wallet-ui/route-titles";
import { AgentsView } from "@turq/wallet-ui/views/agents-view";

export const metadata: Metadata = {
  title: WALLET_ROUTE_TITLES["/agents"],
};

export default function AgentsPage() {
  return (
    <Suspense
      fallback={<div className="surface-sheet p-6 text-sm text-muted">Loading assistants…</div>}
    >
      <AgentsView />
    </Suspense>
  );
}
