import { Suspense } from "react";
import { AgentsView } from "@/components/views/agents-view";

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
