import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  WasmUnlockedSigner,
  initSync,
  wasm_compute_offchain_digest,
  wasm_create_wallet,
  wasm_derive_public_identity,
  wasm_export_mnemonic,
  wasm_generate_mnemonic,
  wasm_import_wallet,
  wasm_verify_offchain_message,
} from "@turq/wallet-core/wasm";

const SAMPLE_FACTORY = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const TESTNET = "Test SDF Network ; September 2015";

function initTestWasm() {
  const wasmBytes = readFileSync(
    resolve(process.cwd(), "../../packages/wallet-core/wasm/turq_crypto_bg.wasm"),
  );
  initSync({ module: wasmBytes });
}

describe("turq-crypto browser WASM module", () => {
  it("generates 24-word mnemonic, encrypts vault, restores deterministically, and signs ML-DSA-65", () => {
    initTestWasm();

    const phrase = wasm_generate_mnemonic();
    expect(phrase.split(/\s+/)).toHaveLength(24);

    const preview = JSON.parse(wasm_derive_public_identity(phrase, SAMPLE_FACTORY, TESTNET));
    expect(preview.public_key_hex).toHaveLength(1952 * 2);
    expect(preview.c_address.startsWith("C")).toBe(true);

    const created = JSON.parse(wasm_create_wallet("strong-pass", SAMPLE_FACTORY, TESTNET));
    expect(created.mnemonic_phrase.split(/\s+/)).toHaveLength(24);

    const restored = JSON.parse(
      wasm_import_wallet(created.mnemonic_phrase, "other-pass", SAMPLE_FACTORY, TESTNET),
    );
    expect(restored.c_address).toBe(created.c_address);
    expect(restored.public_key_hex).toBe(created.public_key_hex);

    expect(wasm_export_mnemonic(created.vault_json, "strong-pass")).toBe(created.mnemonic_phrase);

    const payloadHex = "5a".repeat(32);
    const ts = 1_790_000_000n;

    const digestHex = wasm_compute_offchain_digest(
      "turq.local",
      created.c_address,
      ts,
      "hello post-quantum stellar",
    );
    expect(digestHex).toHaveLength(64);

    // WasmUnlockedSigner caches expanded key in WASM memory and zeroizes on lock()
    expect(() => WasmUnlockedSigner.unlock(created.vault_json, "wrong-pass")).toThrow();
    const signer = WasmUnlockedSigner.unlock(created.vault_json, "strong-pass");
    try {
      const id = JSON.parse(signer.public_identity_json());
      expect(id.c_address).toBe(created.c_address);
      expect(id.public_key_hex).toBe(created.public_key_hex);

      const sorobanSig = signer.sign_soroban_auth(payloadHex);
      expect(sorobanSig).toHaveLength(3309 * 2);

      const msgSig = signer.sign_offchain_message("turq.local", ts, "hello post-quantum stellar");
      expect(msgSig).toHaveLength(3309 * 2);
      expect(
        wasm_verify_offchain_message(
          created.public_key_hex,
          "turq.local",
          created.c_address,
          ts,
          "hello post-quantum stellar",
          msgSig,
        ),
      ).toBe(true);
      expect(
        wasm_verify_offchain_message(
          created.public_key_hex,
          "turq.local",
          created.c_address,
          ts,
          "tampered",
          msgSig,
        ),
      ).toBe(false);

      const adminSig = signer.sign_admin_proof(
        ts,
        "POST",
        "/api/v1/tokens",
        "{}",
        "nonce_12345678",
      );
      expect(adminSig).toHaveLength(3309 * 2);

      // Off-chain signing must reject reserved turq-admin: domains (case-insensitive, trimmed).
      expect(() =>
        signer.sign_offchain_message(
          "turq-admin:v1",
          ts,
          "POST\n/api/v1/tokens\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855\nnonce_12345678",
        ),
      ).toThrow(/reserved admin domain/i);
      expect(() => signer.sign_offchain_message("  TURQ-ADMIN:v2  ", ts, "hello")).toThrow(
        /reserved admin domain/i,
      );

      // Admin proof signed under CONTEXT_ADMIN_PROOF must NOT verify under CONTEXT_OFFCHAIN_MSG.
      expect(
        wasm_verify_offchain_message(
          created.public_key_hex,
          "turq-admin:v1",
          created.c_address,
          ts,
          "POST\n/api/v1/tokens\n44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a\nnonce_12345678",
          adminSig,
        ),
      ).toBe(false);

      signer.lock();
      expect(() => signer.public_identity_json()).toThrow();
      expect(() => signer.sign_soroban_auth(payloadHex)).toThrow();
      expect(() =>
        signer.sign_offchain_message("turq.local", ts, "hello post-quantum stellar"),
      ).toThrow();
      expect(() =>
        signer.sign_admin_proof(ts, "POST", "/api/v1/tokens", "{}", "nonce_12345678"),
      ).toThrow();
    } finally {
      signer.free();
    }
  }, 20_000);

  it("supports single-pass import_and_unlock and staged rebind_factory without exposing secrets", () => {
    initTestWasm();

    const SECOND_FACTORY = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
    const phrase = wasm_generate_mnemonic();
    const expected = JSON.parse(wasm_derive_public_identity(phrase, SAMPLE_FACTORY, TESTNET));
    const expectedSecond = JSON.parse(wasm_derive_public_identity(phrase, SECOND_FACTORY, TESTNET));

    const imported = WasmUnlockedSigner.import_and_unlock(
      phrase,
      "strong-pass",
      SAMPLE_FACTORY,
      TESTNET,
    );
    let metadata: {
      c_address: string;
      public_key_hex: string;
      vault_json: string;
      mnemonic_phrase?: string;
    };
    let signer: WasmUnlockedSigner;
    try {
      metadata = JSON.parse(imported.metadata_json());
      expect(metadata.c_address).toBe(expected.c_address);
      expect(metadata.public_key_hex).toBe(expected.public_key_hex);
      expect(metadata.mnemonic_phrase).toBeUndefined();
      signer = imported.take_signer();
      expect(() => imported.take_signer()).toThrow();
    } finally {
      imported.free();
    }

    try {
      const payloadHex = "5a".repeat(32);
      const sigFromImport = signer.sign_soroban_auth(payloadHex);
      const unlocked = WasmUnlockedSigner.unlock(metadata.vault_json, "strong-pass");
      try {
        expect(unlocked.sign_soroban_auth(payloadHex)).toBe(sigFromImport);
      } finally {
        unlocked.lock();
        unlocked.free();
      }

      // Seed extraction works once on imported signer
      const seed = signer.take_seed();
      expect(seed).toHaveLength(32);
      seed.fill(0);
      expect(() => signer.take_seed()).toThrow();

      // Rebind rejects wrong passphrase and mismatched vault
      expect(() =>
        signer.rebind_factory(metadata.vault_json, "wrong-pass", SECOND_FACTORY, TESTNET),
      ).toThrow();
      const otherVault = JSON.parse(wasm_create_wallet("strong-pass", SAMPLE_FACTORY, TESTNET));
      expect(() =>
        signer.rebind_factory(otherVault.vault_json, "strong-pass", SECOND_FACTORY, TESTNET),
      ).toThrow(/vault integrity mismatch/i);

      // Rebind + abort preserves original c_address
      const staged = JSON.parse(
        signer.rebind_factory(metadata.vault_json, "strong-pass", SECOND_FACTORY, TESTNET),
      ) as { c_address: string; vault_json: string; mnemonic_phrase?: string };
      expect(staged.c_address).toBe(expectedSecond.c_address);
      expect(staged.mnemonic_phrase).toBeUndefined();
      signer.abort_rebind();
      expect(() => signer.commit_rebind()).toThrow();
      expect(JSON.parse(signer.public_identity_json()).c_address).toBe(expected.c_address);

      // Rebind + commit updates c_address and produces a decryptable vault with a fresh nonce
      const rebound = JSON.parse(
        signer.rebind_factory(metadata.vault_json, "strong-pass", SECOND_FACTORY, TESTNET),
      ) as { c_address: string; vault_json: string };
      const origVaultParsed = JSON.parse(metadata.vault_json) as { nonce_b64: string };
      const reboundVaultParsed = JSON.parse(rebound.vault_json) as {
        c_address: string;
        nonce_b64: string;
      };
      expect(reboundVaultParsed.c_address).toBe(expectedSecond.c_address);
      expect(reboundVaultParsed.nonce_b64).not.toBe(origVaultParsed.nonce_b64);

      signer.commit_rebind();
      expect(JSON.parse(signer.public_identity_json()).c_address).toBe(expectedSecond.c_address);
      expect(wasm_export_mnemonic(rebound.vault_json, "strong-pass")).toBe(phrase);
    } finally {
      signer.lock();
      signer.free();
    }
  }, 20_000);
});
