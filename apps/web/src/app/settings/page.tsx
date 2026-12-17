import { Suspense } from "react";
import { SettingsView } from "@/components/views/settings-view";

export default function SettingsPage() {
  return (
    <Suspense
      fallback={
        <div className="rounded-xl border border-hairline bg-slate-panel p-6 text-sm text-muted">
          Loading Settings…
        </div>
      }
    >
      <SettingsView />
    </Suspense>
  );
}
