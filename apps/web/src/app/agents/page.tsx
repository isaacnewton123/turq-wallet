import { Suspense } from "react";
import { AgentsView } from "@/components/views/agents-view";

export default function AgentsPage() {
  return (
    <Suspense
      fallback={
        <div className="rounded-xl border border-hairline bg-slate-panel p-6 text-sm text-muted">
          Loading AI Agents…
        </div>
      }
    >
      <AgentsView />
    </Suspense>
  );
}
