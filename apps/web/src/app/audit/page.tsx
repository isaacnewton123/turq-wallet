import { Suspense } from "react";
import { AuditView } from "@/components/views/audit-view";

export default function AuditPage() {
  return (
    <Suspense
      fallback={
        <div className="rounded-xl border border-hairline bg-slate-panel p-6 text-sm text-muted">
          Loading Quantum Audit…
        </div>
      }
    >
      <AuditView />
    </Suspense>
  );
}
