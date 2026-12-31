import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import {
  WasmUnlockedSigner,
  initSync,
  turq_crypto_version,
  wasm_compute_offchain_digest,
  wasm_create_wallet,
  wasm_derive_public_identity,
  wasm_export_mnemonic,
  wasm_generate_mnemonic,
  wasm_import_wallet,
  wasm_verify_offchain_message,
} from "../../wasm/turq_crypto";
import { deriveBootstrapFactoryId } from "../stellar-xdr";
import { STELLAR_TESTNET_PASSPHRASE } from "../stroops-format";

const TEST_RELAYER = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const TEST_FACTORY = deriveBootstrapFactoryId(TEST_RELAYER, STELLAR_TESTNET_PASSPHRASE);
const TEST_PASSPHRASE = "correct horse battery staple 2026";
const currentDir = path.dirname(fileURLToPath(import.meta.url));

beforeAll(async () => {
  const wasmPath = path.resolve(currentDir, "../../wasm/turq_crypto_bg.wasm");
  const bytes = await readFile(wasmPath);
  initSync({ module: bytes });
});

describe("turq-crypto WASM module", () => {
  it("reports version and creates deterministic 24-word ML-DSA-65 wallets", () => {
    expect(turq_crypto_version()).toBeTruthy();

    const mnemonic = wasm_generate_mnemonic();
    expect(mnemonic.trim().split(/\s+/)).toHaveLength(24);

    const created = JSON.parse(
      wasm_create_wallet(TEST_PASSPHRASE, TEST_FACTORY, STELLAR_TESTNET_PASSPHRASE),
    ) as {
      mnemonic_phrase: string;
      vault_json: string;
      c_address: string;
      public_key_hex: string;
    };

    expect(created.mnemonic_phrase.trim().split(/\s+/)).toHaveLength(24);
    expect(created.c_address.startsWith("C")).toBe(true);
    expect(created.public_key_hex).toHaveLength(1952 * 2);

    const rederived = JSON.parse(
      wasm_derive_public_identity(mnemonic, TEST_FACTORY, STELLAR_TESTNET_PASSPHRASE),
    ) as { c_address: string; public_key_hex: string };

    expect(rederived.c_address.startsWith("C")).toBe(true);
    expect(rederived.public_key_hex).toHaveLength(1952 * 2);
  });

  it("encrypts, unlocks, imports, and exports the vault cleanly", () => {
    const mnemonic = wasm_generate_mnemonic();
    const imported = JSON.parse(
      wasm_import_wallet(mnemonic, TEST_PASSPHRASE, TEST_FACTORY, STELLAR_TESTNET_PASSPHRASE),
    ) as {
      vault_json: string;
      c_address: string;
      public_key_hex: string;
    };

    const restoredWithOtherPass = JSON.parse(
      wasm_import_wallet(mnemonic, "other-passphrase", TEST_FACTORY, STELLAR_TESTNET_PASSPHRASE),
    ) as {
      c_address: string;
      public_key_hex: string;
    };
    expect(restoredWithOtherPass.c_address).toBe(imported.c_address);
    expect(restoredWithOtherPass.public_key_hex).toBe(imported.public_key_hex);

    const rederived = JSON.parse(
      wasm_derive_public_identity(mnemonic, TEST_FACTORY, STELLAR_TESTNET_PASSPHRASE),
    ) as { c_address: string; public_key_hex: string };
    expect(rederived.c_address).toBe(imported.c_address);
    expect(rederived.public_key_hex).toBe(imported.public_key_hex);

    const signer = WasmUnlockedSigner.unlock(imported.vault_json, TEST_PASSPHRASE);
    try {
      const unlocked = JSON.parse(signer.public_identity_json()) as {
        c_address: string;
        public_key_hex: string;
      };
      expect(unlocked.c_address).toBe(imported.c_address);
      expect(unlocked.public_key_hex).toBe(imported.public_key_hex);
    } finally {
      signer.free();
    }
    expect(wasm_export_mnemonic(imported.vault_json, TEST_PASSPHRASE)).toBe(mnemonic);
    expect(() => WasmUnlockedSigner.unlock(imported.vault_json, "wrong-passphrase")).toThrow();
  });

  it("signs Soroban auth payloads, off-chain messages, and admin proofs with domain separation and seed hydration", () => {
    const created = JSON.parse(
      wasm_create_wallet(TEST_PASSPHRASE, TEST_FACTORY, STELLAR_TESTNET_PASSPHRASE),
    ) as {
      vault_json: string;
      c_address: string;
      public_key_hex: string;
    };

    const payloadHex = "ab".repeat(32);
    const ts = BigInt(1_760_000_000);
    const msg = "Approve session with Example App";

    const digestHex = wasm_compute_offchain_digest(
      "https://example.org",
      created.c_address,
      ts,
      msg,
    );
    expect(digestHex).toHaveLength(64);

    // WasmUnlockedSigner caches expanded key in WASM memory and zeroizes on lock()
    expect(() => WasmUnlockedSigner.unlock(created.vault_json, "wrong-passphrase")).toThrow();
    let sorobanSig: string;
    let msgSig: string;
    let adminSig: string;
    const signer = WasmUnlockedSigner.unlock(created.vault_json, TEST_PASSPHRASE);
    try {
      const id = JSON.parse(signer.public_identity_json()) as {
        c_address: string;
        public_key_hex: string;
      };
      expect(id.c_address).toBe(created.c_address);
      expect(id.public_key_hex).toBe(created.public_key_hex);

      sorobanSig = signer.sign_soroban_auth(payloadHex);
      expect(sorobanSig).toHaveLength(3309 * 2);

      msgSig = signer.sign_offchain_message("https://example.org", ts, msg);
      expect(msgSig).toHaveLength(3309 * 2);
      expect(
        wasm_verify_offchain_message(
          created.public_key_hex,
          "https://example.org",
          created.c_address,
          ts,
          msg,
          msgSig,
        ),
      ).toBe(true);
      expect(
        wasm_verify_offchain_message(
          created.public_key_hex,
          "https://other.example.org",
          created.c_address,
          ts,
          msg,
          msgSig,
        ),
      ).toBe(false);
      expect(
        wasm_verify_offchain_message(
          created.public_key_hex,
          "https://example.org",
          created.c_address,
          ts,
          "tampered",
          msgSig,
        ),
      ).toBe(false);

      adminSig = signer.sign_admin_proof(
        ts,
        "POST",
        "/api/v1/freeze",
        '{"freeze":true}',
        "nonce-1",
      );
      expect(adminSig).toHaveLength(3309 * 2);

      // Admin proof signed under CONTEXT_ADMIN_PROOF must NOT verify under CONTEXT_OFFCHAIN_MSG.
      expect(
        wasm_verify_offchain_message(
          created.public_key_hex,
          "turq-admin:v1",
          created.c_address,
          ts,
          "POST\n/api/v1/freeze\nnonce-1",
          adminSig,
        ),
      ).toBe(false);

      // Off-chain signing must reject reserved turq-admin: domains (case-insensitive, trimmed).
      expect(() =>
        signer.sign_offchain_message("turq-admin:v1", ts, "POST\n/api/v1/freeze\nnonce-1"),
      ).toThrow(/reserved admin domain/i);
      expect(() => signer.sign_offchain_message("  TURQ-ADMIN:v2  ", ts, "hello")).toThrow(
        /reserved admin domain/i,
      );

      signer.lock();
      expect(() => signer.public_identity_json()).toThrow();
      expect(() => signer.sign_soroban_auth(payloadHex)).toThrow();
      expect(() => signer.sign_offchain_message("https://example.org", ts, msg)).toThrow();
      expect(() =>
        signer.sign_admin_proof(ts, "POST", "/api/v1/freeze", '{"freeze":true}', "nonce-1"),
      ).toThrow();
    } finally {
      signer.free();
    }

    // Seed-based hydration via take_seed() once + WasmUnlockedSigner.from_seed()
    const freshSigner = WasmUnlockedSigner.unlock(created.vault_json, TEST_PASSPHRASE);
    let seed: Uint8Array;
    try {
      seed = freshSigner.take_seed();
      expect(seed).toBeInstanceOf(Uint8Array);
      expect(seed).toHaveLength(32);
      // Seed can only be extracted once
      expect(() => freshSigner.take_seed()).toThrow();
    } finally {
      freshSigner.lock();
      freshSigner.free();
    }

    const wrongSeed = new Uint8Array(seed);
    wrongSeed[0] = (wrongSeed[0] ?? 0) ^ 0xff;
    expect(() => WasmUnlockedSigner.from_seed(created.vault_json, wrongSeed)).toThrow();
    expect(() => WasmUnlockedSigner.from_seed(created.vault_json, new Uint8Array(16))).toThrow();

    const seedSigner = WasmUnlockedSigner.from_seed(created.vault_json, seed);
    seed.fill(0);
    wrongSeed.fill(0);
    try {
      expect(() => seedSigner.take_seed()).toThrow();
      expect(seedSigner.sign_soroban_auth(payloadHex)).toBe(sorobanSig);
      expect(seedSigner.sign_offchain_message("https://example.org", ts, msg)).toBe(msgSig);
      expect(
        seedSigner.sign_admin_proof(ts, "POST", "/api/v1/freeze", '{"freeze":true}', "nonce-1"),
      ).toBe(adminSig);
    } finally {
      seedSigner.lock();
      seedSigner.free();
    }
  }, 20_000);
});
