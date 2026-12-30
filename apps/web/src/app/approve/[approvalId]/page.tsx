import type { Metadata } from "next";
import { Suspense } from "react";
import { ApproveDetailView } from "@turq/wallet-ui/views/approve-detail-view";

export const metadata: Metadata = {
  title: "Approve Request",
};

export function generateStaticParams() {
  return [{ approvalId: "apr_0" }];
}

export default function ApproveItemPage() {
  return (
    <Suspense
      fallback={
        <main
          id="main-workspace"
          tabIndex={-1}
          className="flex min-h-screen items-center justify-center bg-surface p-4 text-ink"
        >
          <div className="surface-sheet p-6 text-sm text-muted">
            Loading approval details…
          </div>
        </main>
      }
    >
      <ApproveDetailView />
    </Suspense>
  );
}
