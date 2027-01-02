import type { Metadata } from "next";
import { Suspense } from "react";
import { formatWalletDocumentTitle } from "@turq/wallet-ui/route-titles";
import { PortfolioView } from "@turq/wallet-ui/views/portfolio-view";

export const metadata: Metadata = {
  title: {
    absolute: formatWalletDocumentTitle("/"),
  },
};

export default function HomePage() {
  return (
    <Suspense
      fallback={<div className="surface-sheet p-6 text-sm text-muted">Loading wallet…</div>}
    >
      <PortfolioView />
    </Suspense>
  );
}
