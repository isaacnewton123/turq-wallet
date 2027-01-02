import type { Metadata } from "next";
import { Suspense } from "react";
import { WALLET_ROUTE_TITLES } from "@turq/wallet-ui/route-titles";
import { AuditView } from "@turq/wallet-ui/views/audit-view";

export const metadata: Metadata = {
  title: WALLET_ROUTE_TITLES["/audit"],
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
