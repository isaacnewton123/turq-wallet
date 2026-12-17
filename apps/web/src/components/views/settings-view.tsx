"use client";

import { Eye, EyeOff, KeyRound, Lock, ShieldCheck, Trash2 } from "lucide-react";
import { useState } from "react";
import { AddressPill } from "@/components/address-pill";
import { formatActionableError } from "@/lib/api-client";
import { cryptoWorker } from "@/lib/crypto/worker-client";
import { encodeTypedScVal } from "@/lib/stellar-xdr";
import { formatStroopsToUnits7, parseUnits7ToStroops } from "@/lib/stroops";
import { useWallet } from "@/context/wallet-context";

export function SettingsView() {
  const {
    identity,
    accountInfo,
    autoLockMinutes,
    wasmVersion,
    factoryContractId,
    relayerGAddress,
    setAutoLockMinutes,
    lock,
    wipeVault,
    openFreezeModal,
    requestTxApproval,
    announceNotice,
  } = useWallet();

  // Seed reveal state
  const [revealPassphrase, setRevealPassphrase] = useState("");
  const [revealedMnemonic, setRevealedMnemonic] = useState<string | null>(null);
  const [revealError, setRevealError] = useState<string | null>(null);

  // On-chain MaxPerTx state
  const [maxPerTxInput, setMaxPerTxInput] = useState("250");
  const [policyError, setPolicyError] = useState<string | null>(null);

  // Rotate signer state
  const [rotatePkHex, setRotatePkHex] = useState("");
  const [rotateAck, setRotateAck] = useState(false);
  const [rotateError, setRotateError] = useState<string | null>(null);

  // Reset vault state
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [showFullPk, setShowFullPk] = useState(false);

  if (!identity) return null;

  const handleExportMnemonic = async (e: React.FormEvent) => {
    e.preventDefault();
    setRevealError(null);
    try {
      const phrase = await cryptoWorker.exportMnemonic(revealPassphrase);
      setRevealedMnemonic(phrase);
      setRevealPassphrase("");
    } catch (err) {
      setRevealError(formatActionableError(err));
    }
  };

  const handleSetMaxPerTx = async (clear: boolean) => {
    setPolicyError(null);
    let scArg;
    let summary: string;
    if (clear) {
      scArg = encodeTypedScVal("option_i128", "none");
      summary = "Clear on-chain TurqAccount MaxPerTx limit";
    } else {
      try {
        const stroops = parseUnits7ToStroops(maxPerTxInput);
        scArg = encodeTypedScVal("option_i128", stroops.toString());
        summary = `Set on-chain MaxPerTx cap to ${formatStroopsToUnits7(stroops)} XLM`;
      } catch (err) {
        setPolicyError(formatActionableError(err));
        return;
      }
    }

    await requestTxApproval({
      originLabel: "TurqAccount Policy",
      contractId: identity.c_address,
      method: "set_max_per_tx",
      args: [scArg],
      summary,
      balanceDeltaLabel: "Policy configuration",
      activityKind: "policy",
      activityAmountStroops: "0",
    });
  };

  const handleRotateSigner = async (e: React.FormEvent) => {
    e.preventDefault();
    setRotateError(null);
    const cleanHex = rotatePkHex.trim().replace(/^0x/i, "");
    if (!/^[0-9a-fA-F]{3904}$/.test(cleanHex)) {
      setRotateError("ML-DSA-65 verifying key must be exactly 3,904 hex characters (1,952 bytes).");
      return;
    }
    if (!rotateAck) {
      setRotateError("Confirm that you hold the 24-word recovery phrase for the replacement key.");
      return;
    }

    const receipt = await requestTxApproval({
      originLabel: "TurqAccount Signer Rotation",
      contractId: identity.c_address,
      method: "rotate_signer",
      args: [encodeTypedScVal("bytes", cleanHex)],
      summary: "Rotate on-chain ML-DSA-65 owner verifying key",
      balanceDeltaLabel: "Key rotation",
      riskFlags: ["LARGE_AMOUNT"],
      activityKind: "policy",
      activityAmountStroops: "0",
    });
    if (receipt) {
      setRotatePkHex("");
      setRotateAck(false);
      announceNotice("success", `Rotated on-chain ML-DSA-65 signer (${receipt.tx_hash.slice(0, 10)}…).`);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-ink">Settings & Cryptographic Transparency</h1>
        <p className="text-sm text-muted">
          Manage vault session auto-lock, on-chain <code className="font-mono text-turq">TurqAccount</code> policy rules, seed phrase backup, and inspect Stage 1 / Stage 2 signing architecture.
        </p>
      </div>

      {/* Vault Session Controls */}
      <section className="rounded-2xl border border-hairline bg-slate-panel p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-ink">Vault Session & Auto-Lock</h2>
            <p className="text-xs text-muted">
              Locking clears unlocked ML-DSA-65 keys inside the Web Worker memory.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <label htmlFor="auto-lock-select" className="text-xs text-muted">
              Idle Lock
            </label>
            <select
              id="auto-lock-select"
              value={autoLockMinutes}
              onChange={(e) => void setAutoLockMinutes(Number(e.target.value))}
              className="rounded-lg border border-hairline bg-elevated px-3 py-1.5 text-xs text-ink"
            >
              <option value={5}>5 minutes</option>
              <option value={15}>15 minutes</option>
              <option value={30}>30 minutes</option>
              <option value={60}>60 minutes</option>
            </select>
            <button
              type="button"
              onClick={() => void lock()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-elevated px-3 py-1.5 text-xs font-medium text-ink hover:border-turq/60"
            >
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              Lock Vault
            </button>
          </div>
        </div>
      </section>

      {/* On-Chain TurqAccount Policy Controls */}
      <section className="rounded-2xl border border-hairline bg-slate-panel p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-ink">On-Chain TurqAccount Policy</h2>
            <p className="text-xs text-muted">
              Enforced directly inside Soroban <code className="font-mono text-turq">__check_auth</code>.
            </p>
          </div>
          <button
            type="button"
            onClick={openFreezeModal}
            className="rounded-lg border border-danger/50 bg-danger/10 px-3.5 py-1.5 text-xs font-semibold text-danger hover:bg-danger/20"
          >
            {accountInfo?.is_frozen ? "Lift Emergency Freeze" : "Open Emergency Freeze"}
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-hairline bg-obsidian/70 p-4 space-y-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-ink">On-Chain MaxPerTx Cap</span>
              <span className="font-mono tabular-nums text-turq">
                Current:{" "}
                {accountInfo?.max_per_tx_stroops
                  ? `${formatStroopsToUnits7(accountInfo.max_per_tx_stroops)} XLM`
                  : "Unlimited"}
              </span>
            </div>
            <label htmlFor="max-pertx-input" className="sr-only">
              MaxPerTx XLM cap
            </label>
            <input
              id="max-pertx-input"
              type="text"
              inputMode="decimal"
              value={maxPerTxInput}
              onChange={(e) => setMaxPerTxInput(e.target.value)}
              className="w-full rounded-lg border border-hairline bg-slate-panel px-3 py-2 font-mono text-xs tabular-nums text-ink"
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => void handleSetMaxPerTx(false)}
                className="flex-1 rounded-lg bg-turq px-3 py-1.5 text-xs font-semibold text-obsidian"
              >
                Set On-Chain Cap
              </button>
              <button
                type="button"
                onClick={() => void handleSetMaxPerTx(true)}
                className="rounded-lg border border-hairline bg-elevated px-3 py-1.5 text-xs font-medium text-muted hover:text-ink"
              >
                Clear Cap
              </button>
            </div>
            {policyError && (
              <p role="alert" className="text-xs text-danger">
                {policyError}
              </p>
            )}
          </div>

          <form
            onSubmit={(e) => void handleRotateSigner(e)}
            className="rounded-xl border border-hairline bg-obsidian/70 p-4 space-y-3"
          >
            <p className="text-xs font-semibold text-ink">Rotate ML-DSA-65 Verifying Key</p>
            <label htmlFor="rotate-pk-hex" className="sr-only">
              New 1952-byte ML-DSA-65 public key hex
            </label>
            <input
              id="rotate-pk-hex"
              type="text"
              value={rotatePkHex}
              onChange={(e) => setRotatePkHex(e.target.value)}
              placeholder="3,904 hex chars (1,952 bytes)…"
              className="w-full rounded-lg border border-hairline bg-slate-panel px-3 py-2 font-mono text-xs text-ink"
            />
            <label htmlFor="rotate-ack" className="flex cursor-pointer items-center gap-2 text-[11px] text-muted">
              <input
                id="rotate-ack"
                type="checkbox"
                checked={rotateAck}
                onChange={(e) => setRotateAck(e.target.checked)}
                className="h-3.5 w-3.5 accent-[#14D8C4]"
              />
              I hold the offline seed for this replacement ML-DSA-65 key.
            </label>
            {rotateError && (
              <p role="alert" className="text-xs text-danger">
                {rotateError}
              </p>
            )}
            <button
              type="submit"
              className="w-full rounded-lg border border-caution/50 bg-caution/10 px-3 py-1.5 text-xs font-semibold text-caution hover:bg-caution/20"
            >
              Sign rotate_signer (ML-DSA-65)
            </button>
          </form>
        </div>
      </section>

      {/* Re-authenticated Seed Backup */}
      <section className="rounded-2xl border border-hairline bg-slate-panel p-6 space-y-4">
        <div className="flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-turq" aria-hidden="true" />
          <h2 className="text-base font-semibold text-ink">24-Word Recovery Phrase Backup</h2>
        </div>

        {revealedMnemonic ? (
          <div className="space-y-3 rounded-xl border border-caution/40 bg-obsidian/80 p-4">
            <p className="font-mono text-xs leading-relaxed text-ink" translate="no">
              {revealedMnemonic}
            </p>
            <button
              type="button"
              onClick={() => setRevealedMnemonic(null)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-elevated px-3 py-1.5 text-xs font-medium text-ink"
            >
              <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
              Hide Recovery Phrase
            </button>
          </div>
        ) : (
          <form onSubmit={(e) => void handleExportMnemonic(e)} className="flex flex-wrap gap-3">
            <label htmlFor="reveal-passphrase" className="sr-only">
              Vault passphrase to reveal 24-word recovery phrase
            </label>
            <input
              id="reveal-passphrase"
              type="password"
              value={revealPassphrase}
              onChange={(e) => setRevealPassphrase(e.target.value)}
              placeholder="Enter vault passphrase to reveal 24 words…"
              required
              className="min-w-64 flex-1 rounded-lg border border-hairline bg-obsidian px-3 py-2 text-xs text-ink"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-elevated px-4 py-2 text-xs font-semibold text-ink hover:border-turq/60"
            >
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
              Reveal 24 Words
            </button>
          </form>
        )}
        {revealError && (
          <p role="alert" className="text-xs text-danger">
            {revealError}
          </p>
        )}
      </section>

      {/* Stage 1 & Stage 2 Cryptographic Transparency */}
      <section className="rounded-2xl border border-hairline bg-slate-panel p-6 space-y-4 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-turq" aria-hidden="true" />
            <h2 className="text-base font-semibold text-ink">
              Stage 1 / Stage 2 Cryptographic Transparency
            </h2>
          </div>
          <span className="font-mono text-muted">turq-crypto WASM v{wasmVersion}</span>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div className="rounded-xl border border-turq/30 bg-obsidian/70 p-4 space-y-1.5">
            <p className="font-semibold text-turq">Stage 1: User Account Authorization (PQ)</p>
            <p className="text-muted">
              100% NIST FIPS 204 ML-DSA-65 verified on-chain via Stellar Protocol 30 (CAP-0087{" "}
              <code className="font-mono">verify_sig_ml_dsa_65</code>). Zero Ed25519 keys can ever spend from your <code className="font-mono">C…</code> Smart Account.
            </p>
          </div>
          <div className="rounded-xl border border-hairline bg-obsidian/70 p-4 space-y-1.5">
            <p className="font-semibold text-ink">Stage 2: Outer Envelope Fee Sponsorship</p>
            <p className="text-muted">
              Outer Stellar Testnet transaction wrapper uses a disposable Ed25519 relayer account (<code className="font-mono">{relayerGAddress ?? "relayer"}</code>) exclusively to sponsor XLM inclusion/resource fees with zero authority over smart account state.
            </p>
          </div>
        </div>

        <div className="space-y-2 rounded-xl border border-hairline bg-obsidian/60 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-muted">Smart Account (C…)</span>
            <AddressPill address={identity.c_address} />
          </div>
          {factoryContractId && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-muted">TurqFactory Contract</span>
              <AddressPill address={factoryContractId} labelPrefix="TurqFactory" />
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-muted">ML-DSA-65 PK SHA-256</span>
            <code className="font-mono text-ink" translate="no">
              {identity.public_key_sha256_hex}
            </code>
          </div>
          <div>
            <button
              type="button"
              onClick={() => setShowFullPk((v) => !v)}
              className="font-medium text-turq hover:underline"
            >
              {showFullPk ? "Hide 1,952-byte Public Key Hex" : "Inspect Full 1,952-byte Public Key Hex"}
            </button>
            {showFullPk && (
              <pre className="mt-2 max-h-36 overflow-auto break-all rounded bg-obsidian p-2 font-mono text-[10px] text-muted">
                {identity.public_key_hex}
              </pre>
            )}
          </div>
        </div>
      </section>

      {/* Danger Zone: Wipe Local Vault */}
      <section className="rounded-2xl border border-danger/30 bg-slate-panel p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-danger">Reset Local Browser Vault</h2>
            <p className="text-xs text-muted">
              Removes EncryptedVault from IndexedDB on this browser so you can test or restore another 24-word phrase.
            </p>
          </div>
          {!confirmWipe ? (
            <button
              type="button"
              onClick={() => setConfirmWipe(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-danger/50 bg-danger/10 px-4 py-2 text-xs font-semibold text-danger hover:bg-danger/20"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              Wipe Local Vault
            </button>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="confirm-wipe-vault-btn"
                onClick={() => void wipeVault()}
                className="rounded-lg bg-danger px-4 py-2 text-xs font-semibold text-obsidian"
              >
                Confirm Wipe Vault
              </button>
              <button
                type="button"
                onClick={() => setConfirmWipe(false)}
                className="rounded-lg border border-hairline bg-elevated px-3 py-2 text-xs text-muted hover:text-ink"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
