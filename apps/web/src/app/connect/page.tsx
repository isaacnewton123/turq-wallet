import type { Metadata } from "next";
import { Suspense } from "react";
import { TurqConnectView } from "@/components/views/turq-connect-view";

export const metadata: Metadata = {
  title: "Connect App",
};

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
