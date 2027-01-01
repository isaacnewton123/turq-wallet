"use client";

import { Wallet } from "lucide-react";
import { memo } from "react";
import { usePlatformServices } from "../context/platform-adapter";
import { useWalletData } from "../context/wallet-context";

export interface MigrationDestinationCardProps {
  selectedAssetSac: string;
  selectedAssetCode: string;
  isRefreshing?: boolean;
}

export const MigrationDestinationCard = memo(function MigrationDestinationCard({
  selectedAssetSac,
  selectedAssetCode,
  isRefreshing = false,
}: MigrationDestinationCardProps) {
  const { services } = usePlatformServices();
  const { accountInfo } = useWalletData();

  const matchingBalance = accountInfo?.balances.find(
    (entry) => entry.sac_address === selectedAssetSac,
  );

  const formattedBalance = accountInfo
    ? `${services.stroops.formatFriendlyAmount(matchingBalance?.amount_stroops ?? "0")} ${selectedAssetCode}`
    : "—";

  return (
    <div
      data-testid="migration-destination-card"
      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-hairline bg-card px-3 py-2.5 text-xs"
    >
      <div className="flex min-w-0 items-center gap-2">
        <Wallet className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
        <div className="min-w-0">
          <p className="font-medium text-ink">Destination Turq wallet</p>
          <p className="text-caption text-muted">
            Current <span translate="no">{selectedAssetCode}</span> balance
            {isRefreshing ? " · updating…" : ""}
          </p>
        </div>
      </div>
      <p
        data-testid="migration-destination-balance"
        className="font-semibold tabular-nums text-ink"
        translate="no"
      >
        {formattedBalance}
      </p>
    </div>
  );
});
