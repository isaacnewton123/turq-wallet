import type { Metadata } from "next";
import { Suspense } from "react";
import { PortfolioView } from "@turq/wallet-ui/views/portfolio-view";

export const metadata: Metadata = {
  title: {
    absolute: "Portfolio | Turq Wallet",
  },
};

export default function HomePage() {
  return (
    <Suspense
      fallback={
        <div className="surface-sheet p-6 text-sm text-muted">
          Loading wallet…
        </div>
      }
    >
      <PortfolioView />
    </Suspense>
  );
}
