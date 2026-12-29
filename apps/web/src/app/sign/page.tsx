import type { Metadata } from "next";
import { Suspense } from "react";
import { TurqConnectView } from "@/components/views/turq-connect-view";

export const metadata: Metadata = {
  title: "Sign Request",
};

export default function SignPage() {
  return (
    <Suspense
      fallback={
        <main
          id="main-workspace"
          tabIndex={-1}
          className="flex min-h-screen items-center justify-center bg-surface p-4 text-ink"
        >
          <div className="surface-sheet p-6 text-sm text-muted">
            Loading sign request…
          </div>
        </main>
      }
    >
      <TurqConnectView defaultMode="sign" />
    </Suspense>
  );
}
