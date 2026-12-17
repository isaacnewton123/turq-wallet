import { Suspense } from "react";
import { SendSignView } from "@/components/views/send-sign-view";

export default function SendPage() {
  return (
    <Suspense
      fallback={
        <div className="rounded-xl border border-hairline bg-slate-panel p-6 text-sm text-muted">
          Loading Send & Sign…
        </div>
      }
    >
      <SendSignView />
    </Suspense>
  );
}
