import { Suspense } from "react";
import { TurqConnectView } from "@/components/views/turq-connect-view";

export default function ConnectPage() {
  return (
    <Suspense
      fallback={
        <div className="rounded-xl border border-hairline bg-slate-panel p-6 text-sm text-muted">
          Loading Turq Connect…
        </div>
      }
    >
      <TurqConnectView defaultMode="connect" />
    </Suspense>
  );
}
