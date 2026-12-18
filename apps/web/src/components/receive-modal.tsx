"use client";

import { Check, Copy, QrCode, X } from "lucide-react";
import { useEffect, useState } from "react";
import { TechDetails } from "@/components/tech-details";
import { generateQrSvg } from "@/lib/qr";
import { useWallet } from "@/context/wallet-context";

export function ReceiveModal() {
  const { identity, receiveModalOpen, closeReceiveModal } = useWallet();

  if (!receiveModalOpen || !identity) return null;

  return (
    <ReceiveModalDialog
      key={identity.c_address}
      cAddress={identity.c_address}
      onClose={closeReceiveModal}
    />
  );
}

function ReceiveModalDialog({
  cAddress,
  onClose,
}: {
  cAddress: string;
  onClose: () => void;
}) {
  const [qrSvg, setQrSvg] = useState<string>("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    void generateQrSvg(cAddress).then((svg) => {
      if (active) setQrSvg(svg);
    });
    return () => {
      active = false;
    };
  }, [cAddress]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(cAddress);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 overscroll-contain"
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="receive-modal-title"
        className="w-full max-w-md rounded-xl border border-hairline bg-card p-6"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-hairline bg-secondary-container text-on-secondary-container">
              <QrCode className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 id="receive-modal-title" className="font-display text-lg font-semibold text-ink">
                Receive tokens
              </h2>
              <p className="text-xs text-muted">Stellar Testnet address</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close receive modal"
            className="rounded-lg p-1.5 text-muted transition-colors duration-100 hover:bg-container-high hover:text-ink"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-5 flex flex-col items-center space-y-4">
          <div className="flex h-56 w-56 items-center justify-center rounded-xl border border-hairline bg-white p-3">
            {qrSvg ? (
              <div
                data-testid="receive-qr-svg"
                className="h-full w-full [&>svg]:h-full [&>svg]:w-full"
                dangerouslySetInnerHTML={{ __html: qrSvg }}
              />
            ) : (
              <span className="text-xs text-muted">Generating QR…</span>
            )}
          </div>

          <div className="w-full rounded-lg border border-hairline bg-well p-3.5 text-center">
            <p className="text-xs font-semibold text-muted">Your Turq address</p>
            <p
              data-testid="receive-address-text"
              className="mt-1 break-all font-mono text-xs leading-relaxed text-ink"
              translate="no"
            >
              {cAddress}
            </p>
          </div>

          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-on-primary transition-opacity duration-100 hover:opacity-90"
          >
            {copied ? (
              <Check className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Copy className="h-4 w-4" aria-hidden="true" />
            )}
            {copied ? "Address copied" : "Copy address"}
          </button>

          <p className="text-center text-xs text-muted">
            Send XLM, USDC, or any supported Stellar Testnet token to this address.
          </p>

          <TechDetails label="View technical details" className="w-full">
            <p className="leading-relaxed">
              This is a Stellar smart contract address (<code className="font-mono text-ink">C…</code>). Some legacy wallets only support classic <code className="font-mono">G…</code> addresses unless sending via Stellar Soroban / SAC transfer.
            </p>
          </TechDetails>
        </div>
      </div>
    </div>
  );
}
