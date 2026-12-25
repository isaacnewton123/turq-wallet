import { Suspense } from "react";
import { TurqConnectView } from "@/components/views/turq-connect-view";

export default function ConnectPage() {
  return (
    <Suspense
      fallback={
        <div className="surface-sheet p-6 text-sm text-muted">
          Loading connection request…
        </div>
      }
    >
      <TurqConnectView defaultMode="connect" />
    </Suspense>
  );
}
