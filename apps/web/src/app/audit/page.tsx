import type { Metadata } from "next";
import { Suspense } from "react";
import { AuditView } from "@turq/wallet-ui/views/audit-view";

export const metadata: Metadata = {
  title: "Safety Check & Upgrade",
};

export default function AuditPage() {
  return (
    <Suspense
      fallback={<div className="surface-sheet p-6 text-sm text-muted">Loading account check…</div>}
    >
      <AuditView />
    </Suspense>
  );
}
