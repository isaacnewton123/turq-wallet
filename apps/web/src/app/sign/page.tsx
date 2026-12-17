import { Suspense } from "react";
import { TurqConnectView } from "@/components/views/turq-connect-view";

export default function SignPage() {
  return (
    <Suspense
      fallback={
        <div className="rounded-xl border border-hairline bg-slate-panel p-6 text-sm text-muted">
          Loading Turq Connect Signer…
        </div>
      }
    >
      <TurqConnectView defaultMode="sign" />
    </Suspense>
  );
}
