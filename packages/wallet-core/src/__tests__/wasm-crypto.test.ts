import { readFile } from "node:fs/promises";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  WasmUnlockedSigner,
  initSync,
  turq_crypto_version,
  wasm_compute_offchain_digest,
  wasm_derive_public_identity,
  wasm_export_mnemonic,
  wasm_generate_mnemonic,
  wasm_verify_offchain_message,
} from "../../wasm/turq_crypto";
import { parseWasmCryptoError } from "../crypto/worker-protocol";
import { deriveBootstrapFactoryId } from "../stellar-xdr";
import { STELLAR_TESTNET_PASSPHRASE } from "../stroops-format";

const TEST_RELAYER = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const TEST_FACTORY = deriveBootstrapFactoryId(TEST_RELAYER, STELLAR_TESTNET_PASSPHRASE);
const TEST_PASSPHRASE = "correct horse battery staple 2026";
const currentDir = import.meta.dirname;

interface ImportedVaultMetadata {
  vault_json: string;
  c_address: string;
  public_key_hex: string;
}

function importVaultMetadata(mnemonic: string, passphrase: string): ImportedVaultMetadata {
  const imported = WasmUnlockedSigner.import_and_unlock(
    mnemonic,
    passphrase,
    TEST_FACTORY,
    STELLAR_TESTNET_PASSPHRASE,
  );
  let signer: WasmUnlockedSigner | undefined;
  try {
    const metadata = JSON.parse(imported.metadata_json()) as ImportedVaultMetadata;
    signer = imported.take_signer();
    return metadata;
  } finally {
    if (signer) {
      signer.lock();
      signer.free();
    }
    imported.free();
  }
}

function createVaultMetadata(passphrase: string): ImportedVaultMetadata & {
  mnemonic_phrase: string;
} {
  const mnemonic = wasm_generate_mnemonic();
  return {
    mnemonic_phrase: mnemonic,
    ...importVaultMetadata(mnemonic, passphrase),
  };
}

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

    const created = createVaultMetadata(TEST_PASSPHRASE);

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
    const imported = importVaultMetadata(mnemonic, TEST_PASSPHRASE);

    const restoredWithOtherPass = importVaultMetadata(mnemonic, "other-passphrase");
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
    const created = createVaultMetadata(TEST_PASSPHRASE);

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

  it("supports single-pass import_and_unlock and staged rebind_factory without exposing secrets", () => {
    const SECOND_FACTORY = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
    const phrase = wasm_generate_mnemonic();
    const expected = JSON.parse(
      wasm_derive_public_identity(phrase, TEST_FACTORY, STELLAR_TESTNET_PASSPHRASE),
    ) as { c_address: string; public_key_hex: string };
    const expectedSecond = JSON.parse(
      wasm_derive_public_identity(phrase, SECOND_FACTORY, STELLAR_TESTNET_PASSPHRASE),
    ) as { c_address: string };

    const imported = WasmUnlockedSigner.import_and_unlock(
      phrase,
      TEST_PASSPHRASE,
      TEST_FACTORY,
      STELLAR_TESTNET_PASSPHRASE,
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
      const payloadHex = "ab".repeat(32);
      const sigFromImport = signer.sign_soroban_auth(payloadHex);
      const unlocked = WasmUnlockedSigner.unlock(metadata.vault_json, TEST_PASSPHRASE);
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
        signer.rebind_factory(
          metadata.vault_json,
          "wrong-pass",
          SECOND_FACTORY,
          STELLAR_TESTNET_PASSPHRASE,
        ),
      ).toThrow();
      const otherVault = createVaultMetadata(TEST_PASSPHRASE);
      expect(() =>
        signer.rebind_factory(
          otherVault.vault_json,
          TEST_PASSPHRASE,
          SECOND_FACTORY,
          STELLAR_TESTNET_PASSPHRASE,
        ),
      ).toThrow(/vault integrity mismatch/i);

      // Rebind + abort preserves original c_address
      const staged = JSON.parse(
        signer.rebind_factory(
          metadata.vault_json,
          TEST_PASSPHRASE,
          SECOND_FACTORY,
          STELLAR_TESTNET_PASSPHRASE,
        ),
      ) as { c_address: string; vault_json: string; mnemonic_phrase?: string };
      expect(staged.c_address).toBe(expectedSecond.c_address);
      expect(staged.mnemonic_phrase).toBeUndefined();
      signer.abort_rebind();
      expect(() => signer.commit_rebind()).toThrow();
      expect((JSON.parse(signer.public_identity_json()) as { c_address: string }).c_address).toBe(
        expected.c_address,
      );

      // Rebind + commit updates c_address and produces a decryptable vault with a fresh nonce
      const rebound = JSON.parse(
        signer.rebind_factory(
          metadata.vault_json,
          TEST_PASSPHRASE,
          SECOND_FACTORY,
          STELLAR_TESTNET_PASSPHRASE,
        ),
      ) as { c_address: string; vault_json: string; mnemonic_phrase?: string };
      expect(rebound.c_address).toBe(expectedSecond.c_address);
      expect(rebound.mnemonic_phrase).toBeUndefined();
      const origVaultParsed = JSON.parse(metadata.vault_json) as { nonce_b64: string };
      const reboundVaultParsed = JSON.parse(rebound.vault_json) as {
        c_address: string;
        nonce_b64: string;
      };
      expect(reboundVaultParsed.c_address).toBe(expectedSecond.c_address);
      expect(reboundVaultParsed.nonce_b64).not.toBe(origVaultParsed.nonce_b64);

      signer.commit_rebind();
      expect((JSON.parse(signer.public_identity_json()) as { c_address: string }).c_address).toBe(
        expectedSecond.c_address,
      );
      expect(wasm_export_mnemonic(rebound.vault_json, TEST_PASSPHRASE)).toBe(phrase);
    } finally {
      signer.lock();
      signer.free();
    }
  }, 20_000);

  it("emits structured JSON { code, message } errors for unlock, mnemonic, and passphrase failures", () => {
    const created = createVaultMetadata(TEST_PASSPHRASE);

    let wrongPassErr: unknown;
    try {
      WasmUnlockedSigner.unlock(created.vault_json, "definitely-wrong-passphrase");
    } catch (err) {
      wrongPassErr = err;
    }
    const parsedWrongPass = parseWasmCryptoError(wrongPassErr);
    expect(parsedWrongPass).not.toBeNull();
    expect(parsedWrongPass?.code).toBe("VAULT_CRYPTO_FAILED");

    let badMnemonicErr: unknown;
    try {
      wasm_derive_public_identity(
        "not a valid mnemonic phrase",
        TEST_FACTORY,
        STELLAR_TESTNET_PASSPHRASE,
      );
    } catch (err) {
      badMnemonicErr = err;
    }
    const parsedBadMnemonic = parseWasmCryptoError(badMnemonicErr);
    expect(parsedBadMnemonic).not.toBeNull();
    expect(parsedBadMnemonic?.code).toBe("INVALID_MNEMONIC");

    let emptyPassErr: unknown;
    try {
      WasmUnlockedSigner.import_and_unlock(
        created.mnemonic_phrase,
        "",
        TEST_FACTORY,
        STELLAR_TESTNET_PASSPHRASE,
      );
    } catch (err) {
      emptyPassErr = err;
    }
    const parsedEmptyPass = parseWasmCryptoError(emptyPassErr);
    expect(parsedEmptyPass).not.toBeNull();
    expect(parsedEmptyPass?.code).toBe("EMPTY_PASSPHRASE");
  }, 20_000);
});
