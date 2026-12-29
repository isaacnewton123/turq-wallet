"use client";

import { Check, Copy, ExternalLink, QrCode, X } from "lucide-react";
import { useEffect, useState } from "react";
import { generateQrSvg } from "@/lib/qr";
import { stellarExpertContractUrl } from "@/lib/stroops";
import type { AnnounceNoticeOptions, ToastKind } from "@/lib/toast-queue";
import { useWallet } from "@/context/wallet-context";

export function ReceiveModal() {
  const { identity, receiveModalOpen, closeReceiveModal, announceNotice } = useWallet();

  if (!receiveModalOpen || !identity) return null;

  return (
    <ReceiveModalDialog
      key={identity.c_address}
      cAddress={identity.c_address}
      onClose={closeReceiveModal}
      announceNotice={announceNotice}
    />
  );
}

function ReceiveModalDialog({
  cAddress,
  onClose,
  announceNotice,
}: {
  cAddress: string;
  onClose: () => void;
  announceNotice: (kind: ToastKind, text: string, options?: AnnounceNoticeOptions) => void;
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
      announceNotice("success", "Wallet address copied.", { durationMs: 2400 });
    } catch {
      // Clipboard API can fail in restricted browser contexts.
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 overscroll-contain"
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="receive-modal-title"
        className="surface-sheet max-h-[90dvh] w-full max-w-md min-w-0 overflow-y-auto p-6 sm:p-7"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-secondary-container text-on-secondary-container">
              <QrCode className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 id="receive-modal-title" className="text-lg font-semibold text-ink">
                Receive tokens
              </h2>
              <p className="text-xs text-muted">Stellar Testnet address</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close receive modal"
            className="rounded-full p-2 text-muted transition-colors duration-150 hover:bg-well hover:text-ink"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-6 flex flex-col items-center space-y-5">
          <div className="flex h-52 w-52 items-center justify-center rounded-3xl border border-hairline bg-white p-3.5">
            {qrSvg ? (
              <div
                data-testid="receive-qr-svg"
                role="img"
                aria-label="QR code for your Stellar receive address"
                className="h-full w-full [&>svg]:h-full [&>svg]:w-full"
                dangerouslySetInnerHTML={{ __html: qrSvg }}
              />
            ) : (
              <span className="text-xs text-muted">Generating QR…</span>
            )}
          </div>

          <div className="w-full min-w-0 rounded-2xl bg-well p-4 text-center">
            <p className="text-xs font-medium text-muted">Your Turq address</p>
            <p
              data-testid="receive-address-text"
              className="mt-1.5 break-all font-mono text-xs leading-relaxed text-ink"
              translate="no"
            >
              {cAddress}
            </p>
          </div>

          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-full bg-primary px-5 text-sm font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90"
          >
            {copied ? (
              <Check className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Copy className="h-4 w-4" aria-hidden="true" />
            )}
            {copied ? "Address copied" : "Copy address"}
          </button>

          <a
            href={stellarExpertContractUrl(cAddress)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary hover:underline"
          >
            View on StellarExpert
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </a>

          <p className="text-center text-xs text-muted">
            Send XLM, USDC, or any supported Stellar Testnet token to this address.
          </p>
        </div>
      </div>
    </div>
  );
}
