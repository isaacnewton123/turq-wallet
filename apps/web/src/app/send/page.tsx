import type { Metadata } from "next";
import { Suspense } from "react";
import { SendSignView } from "@turq/wallet-ui/views/send-sign-view";

export const metadata: Metadata = {
  title: "Send",
};

export default function SendPage() {
  return (
    <Suspense
      fallback={
        <div className="surface-sheet p-6 text-sm text-muted">Loading Send…</div>
      }
    >
      <SendSignView />
    </Suspense>
  );
}
