import type { Metadata } from "next";
import { Suspense } from "react";
import { SettingsView } from "@turq/wallet-ui/views/settings-view";

export const metadata: Metadata = {
  title: "Settings",
};

export default function SettingsPage() {
  return (
    <Suspense
      fallback={
        <div className="surface-sheet p-6 text-sm text-muted">
          Loading settings…
        </div>
      }
    >
      <SettingsView />
    </Suspense>
  );
}
