import type { Metadata } from "next";
import { Suspense } from "react";
import { AgentsView } from "@turq/wallet-ui/views/agents-view";

export const metadata: Metadata = {
  title: "AI Assistants",
};

export default function AgentsPage() {
  return (
    <Suspense
      fallback={
        <div className="surface-sheet p-6 text-sm text-muted">
          Loading assistants…
        </div>
      }
    >
      <AgentsView />
    </Suspense>
  );
}
