"use client";

import type { QrMatrix } from "@turq/wallet-core/qr";
import { AlertTriangle, ExternalLink, QrCode, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { usePlatformServices } from "../context/platform-adapter";
import { useWalletActions, useWalletAuth, useWalletUi } from "../context/wallet-context";
import type { AnnounceNoticeOptions, ToastKind } from "../types";
import { AccessibleDialog } from "./accessible-dialog";
import { CopyButton } from "./copy-button";
import { fluidButtonClassName } from "./fluid-button";

function buildQrPathData(matrix: QrMatrix): string {
  const { margin, rows } = matrix;
  const commands: string[] = [];
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex];
    if (!row) continue;
    let col = 0;
    while (col < row.length) {
      if (!row[col]) {
        col += 1;
        continue;
      }
      const start = col;
      while (col < row.length && row[col]) {
        col += 1;
      }
      const runLength = col - start;
      commands.push(`M${start + margin} ${rowIndex + margin}h${runLength}v1h-${runLength}z`);
    }
  }
  return commands.join("");
}

export function ReceiveModal() {
  const { identity } = useWalletAuth();
  const { receiveModalOpen } = useWalletUi();
  const { closeReceiveModal, announceNotice } = useWalletActions();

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
  const { services } = usePlatformServices();
  const [qrMatrix, setQrMatrix] = useState<QrMatrix | null>(null);

  useEffect(() => {
    let active = true;
    void services.qr.generateQrMatrix(cAddress).then((matrix) => {
      if (active) setQrMatrix(matrix);
    });
    return () => {
      active = false;
    };
  }, [cAddress, services.qr]);

  const qrPathData = useMemo(() => (qrMatrix ? buildQrPathData(qrMatrix) : ""), [qrMatrix]);
  const qrViewBoxSize = qrMatrix ? qrMatrix.size + qrMatrix.margin * 2 : 0;

  return (
    <AccessibleDialog
      modal={true}
      onClose={onClose}
      labelledBy="receive-modal-title"
      className="surface-sheet turq-scroll max-h-[92dvh] w-[calc(100dvw-1.5rem)] max-w-md min-w-0 overflow-y-auto"
    >
      <div className="p-5 @sm/dialog:p-7">
        <div className="flex items-start justify-between gap-3 @sm/dialog:gap-4">
          <div className="flex items-center gap-2.5 @sm/dialog:gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-2xl bg-secondary-container text-on-secondary-container @sm/dialog:h-10 @sm/dialog:w-10">
              <QrCode className="h-4 w-4 @sm/dialog:h-5 @sm/dialog:w-5" aria-hidden="true" />
            </div>
            <div>
              <h1
                id="receive-modal-title"
                className="text-base font-semibold text-ink @sm/dialog:text-lg"
              >
                Receive tokens
              </h1>
              <p className="text-xs text-muted">Stellar Testnet address</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close receive modal"
            className="rounded-full p-1.5 text-muted transition-colors duration-150 hover:bg-well hover:text-ink @sm/dialog:p-2"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-5 flex flex-col items-center space-y-4 @sm/dialog:mt-6 @sm/dialog:space-y-5">
          <div
            data-testid="receive-testnet-warning"
            className="flex w-full min-w-0 items-start gap-2.5 rounded-2xl border border-caution/35 bg-well p-3 text-left text-xs text-ink @sm/dialog:p-3.5"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-caution" aria-hidden="true" />
            <p className="min-w-0 flex-1 leading-relaxed">
              Test tokens only. Do not send real XLM or USDC to this address.
            </p>
          </div>

          <div className="flex h-44 w-44 items-center justify-center rounded-3xl border border-hairline bg-white p-3 @sm/dialog:h-52 @sm/dialog:w-52 @sm/dialog:p-3.5">
            {qrMatrix ? (
              <div
                data-testid="receive-qr-svg"
                role="img"
                aria-label="QR code for your Stellar receive address"
                className="h-full w-full [&>svg]:h-full [&>svg]:w-full"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox={`0 0 ${qrViewBoxSize} ${qrViewBoxSize}`}
                  shapeRendering="crispEdges"
                  aria-hidden="true"
                >
                  <rect width={qrViewBoxSize} height={qrViewBoxSize} fill="#FFFFFF" />
                  <path fill="#070B0E" d={qrPathData} />
                </svg>
              </div>
            ) : (
              <span className="text-xs font-medium text-[#070B0E]">Generating QR…</span>
            )}
          </div>

          <div className="w-full min-w-0 rounded-2xl bg-well p-3.5 text-center @sm/dialog:p-4">
            <p className="text-xs font-medium text-muted">Your Turq address</p>
            <p
              data-testid="receive-address-text"
              className="mt-1 break-all font-mono text-caption leading-relaxed text-ink @sm/dialog:mt-1.5 @sm/dialog:text-xs"
              translate="no"
            >
              {cAddress}
            </p>
          </div>

          <CopyButton
            text={cAddress}
            label="Copy address"
            copiedLabel="Address copied"
            errorLabel="Copy failed"
            iconClassName="h-4 w-4"
            onCopySuccess={() =>
              announceNotice("success", "Wallet address copied.", { durationMs: 2400 })
            }
            onCopyError={() =>
              announceNotice("error", "Could not copy wallet address. Select and copy it manually.")
            }
            liveStatus={{
              copiedMessage: "Wallet address copied.",
              errorMessage: "Could not copy wallet address. Select and copy it manually.",
            }}
            className={fluidButtonClassName(
              "lg-to-xl-dialog",
              "w-full gap-2 rounded-full bg-primary px-5 text-xs font-semibold text-on-primary transition-opacity duration-150 hover:opacity-90 @sm/dialog:text-sm",
            )}
          />

          <a
            href={services.stroops.stellarExpertContractUrl(cAddress)}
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
    </AccessibleDialog>
  );
}
