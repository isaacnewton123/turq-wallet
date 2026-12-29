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
  wasm_sign_admin_proof,
  wasm_sign_offchain_message,
  wasm_sign_soroban_auth,
  wasm_unlock_vault,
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

    const unlocked = JSON.parse(wasm_unlock_vault(created.vault_json, "strong-pass"));
    expect(unlocked.c_address).toBe(created.c_address);
    expect(() => wasm_unlock_vault(created.vault_json, "wrong-pass")).toThrow();

    expect(wasm_export_mnemonic(created.vault_json, "strong-pass")).toBe(
      created.mnemonic_phrase,
    );

    const payloadHex = "5a".repeat(32);
    const sorobanSig = wasm_sign_soroban_auth(created.vault_json, "strong-pass", payloadHex);
    expect(sorobanSig).toHaveLength(3309 * 2);

    const ts = 1_790_000_000n;
    const msgSig = wasm_sign_offchain_message(
      created.vault_json,
      "strong-pass",
      "turq.local",
      ts,
      "hello post-quantum stellar",
    );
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

    const digestHex = wasm_compute_offchain_digest(
      "turq.local",
      created.c_address,
      ts,
      "hello post-quantum stellar",
    );
    expect(digestHex).toHaveLength(64);

    const adminSig = wasm_sign_admin_proof(
      created.vault_json,
      "strong-pass",
      ts,
      "POST",
      "/api/v1/tokens",
      "{}",
      "nonce_12345678",
    );
    expect(adminSig).toHaveLength(3309 * 2);

    // WasmUnlockedSigner caches expanded key in WASM memory and zeroizes on lock()
    expect(() => WasmUnlockedSigner.unlock(created.vault_json, "wrong-pass")).toThrow();
    const signer = WasmUnlockedSigner.unlock(created.vault_json, "strong-pass");
    try {
      const id = JSON.parse(signer.public_identity_json());
      expect(id.c_address).toBe(created.c_address);
      expect(id.public_key_hex).toBe(created.public_key_hex);
      expect(signer.sign_soroban_auth(payloadHex)).toBe(sorobanSig);
      expect(signer.sign_offchain_message("turq.local", ts, "hello post-quantum stellar")).toBe(
        msgSig,
      );
      expect(
        signer.sign_admin_proof(ts, "POST", "/api/v1/tokens", "{}", "nonce_12345678"),
      ).toBe(adminSig);
      expect(() =>
        signer.sign_offchain_message("turq-admin:v1", ts, "hello"),
      ).toThrow(/reserved admin domain/i);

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

    // Off-chain signing must reject reserved turq-admin: domains (case-insensitive, trimmed).
    expect(() =>
      wasm_sign_offchain_message(
        created.vault_json,
        "strong-pass",
        "turq-admin:v1",
        ts,
        "POST\n/api/v1/tokens\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855\nnonce_12345678",
      ),
    ).toThrow(/reserved admin domain/i);
    expect(() =>
      wasm_sign_offchain_message(
        created.vault_json,
        "strong-pass",
        "  TURQ-ADMIN:v2  ",
        ts,
        "hello",
      ),
    ).toThrow(/reserved admin domain/i);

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
  }, 20_000);
});
