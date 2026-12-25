import { Suspense } from "react";
import { AuditView } from "@/components/views/audit-view";

export default function AuditPage() {
  return (
    <Suspense
      fallback={
        <div className="surface-sheet p-6 text-sm text-muted">
          Loading account check…
        </div>
      }
    >
      <AuditView />
    </Suspense>
  );
}
