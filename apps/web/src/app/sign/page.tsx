import { Suspense } from "react";
import { TurqConnectView } from "@/components/views/turq-connect-view";

export default function SignPage() {
  return (
    <Suspense
      fallback={
        <div className="surface-sheet p-6 text-sm text-muted">
          Loading sign request…
        </div>
      }
    >
      <TurqConnectView defaultMode="sign" />
    </Suspense>
  );
}
