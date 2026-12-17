import { Suspense } from "react";
import { ApproveDetailView } from "@/components/views/approve-detail-view";

export function generateStaticParams() {
  return [{ approvalId: "apr_preview" }];
}

export default function ApproveItemPage() {
  return (
    <Suspense
      fallback={
        <div className="rounded-xl border border-hairline bg-slate-panel p-6 text-sm text-muted">
          Loading approval details…
        </div>
      }
    >
      <ApproveDetailView />
    </Suspense>
  );
}
