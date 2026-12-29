export const ML_DSA_65_SEED_LEN = 32;

export interface SessionSeedMetadata {
  signingSeed: Uint8Array;
  publicKeyHex: string;
}

export interface SealedSessionEnvelope {
  version?: 2;
  keyB64: string;
  ivB64: string;
  ciphertextB64: string;
  expiresAt: number;
  autoLockMinutes: number;
  publicKeyHex?: string;
}

export interface UnsealedSession {
  passphrase: string;
  signingSeed: Uint8Array | null;
  publicKeyHex: string | null;
  autoLockMinutes: number;
  expiresAt: number;
}

interface SessionPayloadV2 {
  passphrase: string;
  seedB64?: string;
  publicKeyHex?: string;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const buffer = new ArrayBuffer(binary.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function buildSessionAad(
  publicKeyHex: string | undefined,
  expiresAt: number,
  autoLockMinutes: number,
): Uint8Array<ArrayBuffer> {
  const encoded = textEncoder.encode(
    `turq-session:v2|${publicKeyHex ?? ""}|${expiresAt}|${autoLockMinutes}`,
  );
  const copy = new Uint8Array(new ArrayBuffer(encoded.byteLength));
  copy.set(encoded);
  return copy;
}

export async function sealSessionPassphrase(
  passphrase: string,
  autoLockMinutes: number,
  now = Date.now(),
  seedMeta?: SessionSeedMetadata,
): Promise<SealedSessionEnvelope> {
  if (seedMeta) {
    if (seedMeta.signingSeed.byteLength !== ML_DSA_65_SEED_LEN) {
      throw new Error("Expected 32-byte ML-DSA-65 signing seed");
    }
    if (!seedMeta.publicKeyHex) {
      throw new Error("Missing public key metadata for sealed session seed");
    }
  }

  const safeMinutes = Math.max(0, Math.min(240, Math.trunc(autoLockMinutes)));
  const expiresAt = safeMinutes === 0 ? 0 : now + safeMinutes * 60_000;

  const keyBytes = crypto.getRandomValues(new Uint8Array(32));
  const ivBytes = crypto.getRandomValues(new Uint8Array(12));
  const payload: SessionPayloadV2 = seedMeta
    ? {
        passphrase,
        seedB64: bytesToBase64(seedMeta.signingSeed),
        publicKeyHex: seedMeta.publicKeyHex,
      }
    : { passphrase };
  const plaintext = textEncoder.encode(JSON.stringify(payload));
  const aad = buildSessionAad(seedMeta?.publicKeyHex, expiresAt, safeMinutes);

  try {
    const cryptoKey = await crypto.subtle.importKey(
      "raw",
      keyBytes,
      { name: "AES-GCM" },
      false,
      ["encrypt"],
    );
    const cipherBuf = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: ivBytes, additionalData: aad },
      cryptoKey,
      plaintext,
    );

    const envelope: SealedSessionEnvelope = {
      version: 2,
      keyB64: bytesToBase64(keyBytes),
      ivB64: bytesToBase64(ivBytes),
      ciphertextB64: bytesToBase64(new Uint8Array(cipherBuf)),
      expiresAt,
      autoLockMinutes: safeMinutes,
      ...(seedMeta ? { publicKeyHex: seedMeta.publicKeyHex } : {}),
    };
    return envelope;
  } finally {
    plaintext.fill(0);
    keyBytes.fill(0);
  }
}

export async function unsealSessionPassphrase(
  envelope: SealedSessionEnvelope | null | undefined,
  now = Date.now(),
): Promise<UnsealedSession | null> {
  if (!envelope || typeof envelope.ciphertextB64 !== "string") {
    return null;
  }
  if (envelope.expiresAt > 0 && now >= envelope.expiresAt) {
    return null;
  }
  let keyBytes: Uint8Array<ArrayBuffer> | null = null;
  try {
    keyBytes = base64ToBytes(envelope.keyB64);
    const ivBytes = base64ToBytes(envelope.ivB64);
    const ciphertext = base64ToBytes(envelope.ciphertextB64);
    const cryptoKey = await crypto.subtle.importKey(
      "raw",
      keyBytes,
      { name: "AES-GCM" },
      false,
      ["decrypt"],
    );
    const algorithm: AesGcmParams =
      envelope.version === 2
        ? {
            name: "AES-GCM",
            iv: ivBytes,
            additionalData: buildSessionAad(
              envelope.publicKeyHex,
              envelope.expiresAt,
              envelope.autoLockMinutes,
            ),
          }
        : { name: "AES-GCM", iv: ivBytes };
    const plainBuf = await crypto.subtle.decrypt(algorithm, cryptoKey, ciphertext);
    const plainView = new Uint8Array(plainBuf);
    let decoded: string;
    try {
      decoded = textDecoder.decode(plainView);
    } finally {
      plainView.fill(0);
    }

    if (envelope.version === 2) {
      const parsed = JSON.parse(decoded) as Partial<SessionPayloadV2>;
      if (typeof parsed.passphrase !== "string" || parsed.passphrase.length === 0) {
        return null;
      }
      let signingSeed: Uint8Array | null = null;
      let publicKeyHex: string | null = null;
      if (parsed.seedB64 !== undefined) {
        if (typeof parsed.seedB64 !== "string" || typeof parsed.publicKeyHex !== "string") {
          return null;
        }
        signingSeed = base64ToBytes(parsed.seedB64);
        if (
          signingSeed.byteLength !== ML_DSA_65_SEED_LEN ||
          parsed.publicKeyHex.length === 0 ||
          (envelope.publicKeyHex !== undefined && envelope.publicKeyHex !== parsed.publicKeyHex)
        ) {
          signingSeed.fill(0);
          return null;
        }
        publicKeyHex = parsed.publicKeyHex;
      }
      return {
        passphrase: parsed.passphrase,
        signingSeed,
        publicKeyHex,
        autoLockMinutes: envelope.autoLockMinutes,
        expiresAt: envelope.expiresAt,
      };
    }

    return {
      passphrase: decoded,
      signingSeed: null,
      publicKeyHex: null,
      autoLockMinutes: envelope.autoLockMinutes,
      expiresAt: envelope.expiresAt,
    };
  } catch {
    return null;
  } finally {
    keyBytes?.fill(0);
  }
}

export function isAllowedDappOrigin(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.origin;
    }
    return null;
  } catch {
    return null;
  }
}
