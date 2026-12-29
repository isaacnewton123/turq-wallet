import { readFile } from "node:fs/promises";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  WasmUnlockedSigner,
  initSync,
  turq_crypto_version,
  wasm_create_wallet,
  wasm_derive_public_identity,
  wasm_export_mnemonic,
  wasm_generate_mnemonic,
  wasm_import_wallet,
  wasm_sign_admin_proof,
  wasm_sign_offchain_message,
  wasm_sign_soroban_auth,
  wasm_unlock_vault,
  wasm_verify_offchain_message,
} from "@turq/wallet-core/wasm";
import { deriveBootstrapFactoryId } from "@turq/wallet-core";
import { STELLAR_TESTNET_PASSPHRASE } from "@turq/wallet-core";

const TEST_RELAYER = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const TEST_FACTORY = deriveBootstrapFactoryId(TEST_RELAYER, STELLAR_TESTNET_PASSPHRASE);
const TEST_PASSPHRASE = "correct horse battery staple 2026";

beforeAll(async () => {
  const wasmPath = path.resolve(
    __dirname,
    "../../../packages/wallet-core/wasm/turq_crypto_bg.wasm",
  );
  const bytes = await readFile(wasmPath);
  initSync({ module: bytes });
});

describe("turq-crypto WASM inside extension bundle", () => {
  it("reports version and creates deterministic 24-word ML-DSA-65 wallets", () => {
    expect(turq_crypto_version()).toBeTruthy();

    const mnemonic = wasm_generate_mnemonic();
    expect(mnemonic.trim().split(/\s+/)).toHaveLength(24);

    const created = JSON.parse(
      wasm_create_wallet(TEST_PASSPHRASE, TEST_FACTORY, STELLAR_TESTNET_PASSPHRASE),
    ) as {
      mnemonic_phrase?: string;
      vault_json: string;
      c_address: string;
      public_key_hex: string;
    };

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

    const rederived = JSON.parse(
      wasm_derive_public_identity(mnemonic, TEST_FACTORY, STELLAR_TESTNET_PASSPHRASE),
    ) as { c_address: string; public_key_hex: string };
    expect(rederived.c_address).toBe(imported.c_address);
    expect(rederived.public_key_hex).toBe(imported.public_key_hex);

    const unlocked = JSON.parse(wasm_unlock_vault(imported.vault_json, TEST_PASSPHRASE)) as {
      c_address: string;
      public_key_hex: string;
    };
    expect(unlocked.c_address).toBe(imported.c_address);
    expect(wasm_export_mnemonic(imported.vault_json, TEST_PASSPHRASE)).toBe(mnemonic);
    expect(() => wasm_unlock_vault(imported.vault_json, "wrong-passphrase")).toThrow();
  });

  it("signs Soroban auth payloads, off-chain messages, and admin proofs", () => {
    const created = JSON.parse(
      wasm_create_wallet(TEST_PASSPHRASE, TEST_FACTORY, STELLAR_TESTNET_PASSPHRASE),
    ) as {
      vault_json: string;
      c_address: string;
      public_key_hex: string;
    };

    const payloadHex = "ab".repeat(32);
    const sorobanSig = wasm_sign_soroban_auth(created.vault_json, TEST_PASSPHRASE, payloadHex);
    expect(sorobanSig).toHaveLength(3309 * 2);

    const ts = BigInt(1_760_000_000);
    const msg = "Approve session with Example App";
    const msgSig = wasm_sign_offchain_message(
      created.vault_json,
      TEST_PASSPHRASE,
      "https://example.org",
      ts,
      msg,
    );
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

    const adminSig = wasm_sign_admin_proof(
      created.vault_json,
      TEST_PASSPHRASE,
      ts,
      "POST",
      "/api/v1/freeze",
      '{"freeze":true}',
      "nonce-1",
    );
    expect(adminSig).toHaveLength(3309 * 2);

    // WasmUnlockedSigner caches expanded key in WASM memory and zeroizes on lock()
    expect(() => WasmUnlockedSigner.unlock(created.vault_json, "wrong-passphrase")).toThrow();
    const signer = WasmUnlockedSigner.unlock(created.vault_json, TEST_PASSPHRASE);
    try {
      const id = JSON.parse(signer.public_identity_json()) as {
        c_address: string;
        public_key_hex: string;
      };
      expect(id.c_address).toBe(created.c_address);
      expect(id.public_key_hex).toBe(created.public_key_hex);
      expect(signer.sign_soroban_auth(payloadHex)).toBe(sorobanSig);
      expect(signer.sign_offchain_message("https://example.org", ts, msg)).toBe(msgSig);
      expect(
        signer.sign_admin_proof(ts, "POST", "/api/v1/freeze", '{"freeze":true}', "nonce-1"),
      ).toBe(adminSig);
      expect(() =>
        signer.sign_offchain_message("turq-admin:v1", ts, "hello"),
      ).toThrow(/reserved admin domain/i);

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

    expect(() =>
      wasm_sign_offchain_message(
        created.vault_json,
        TEST_PASSPHRASE,
        "turq-admin:v1",
        ts,
        "POST\n/api/v1/freeze\nnonce-1",
      ),
    ).toThrow(/reserved admin domain/i);
    expect(() =>
      wasm_sign_offchain_message(
        created.vault_json,
        TEST_PASSPHRASE,
        " TURQ-ADMIN:v2 ",
        ts,
        "hello",
      ),
    ).toThrow(/reserved admin domain/i);
  }, 20_000);
});
