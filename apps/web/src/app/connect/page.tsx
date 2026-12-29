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
        <main
          id="main-workspace"
          tabIndex={-1}
          className="flex min-h-screen items-center justify-center bg-surface p-4 text-ink"
        >
          <div className="surface-sheet p-6 text-sm text-muted">
            Loading connection request…
          </div>
        </main>
      }
    >
      <TurqConnectView defaultMode="connect" />
    </Suspense>
  );
}
