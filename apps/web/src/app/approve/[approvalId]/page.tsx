import type { Metadata } from "next";
import { Suspense } from "react";
import { ApproveDetailView } from "@/components/views/approve-detail-view";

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
        <div className="surface-sheet p-6 text-sm text-muted">
          Loading approval details…
        </div>
      }
    >
      <ApproveDetailView />
    </Suspense>
  );
}
