import { Suspense } from "react";
import { SettingsView } from "@/components/views/settings-view";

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
