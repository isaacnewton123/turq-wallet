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
        <div className="surface-sheet p-6 text-sm text-muted">
          Loading sign request…
        </div>
      }
    >
      <TurqConnectView defaultMode="sign" />
    </Suspense>
  );
}
