import type { Metadata } from "next";
import { Suspense } from "react";
import { AuditView } from "@turq/wallet-ui";

export const metadata: Metadata = {
  title: "Upgrade Audit",
};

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
