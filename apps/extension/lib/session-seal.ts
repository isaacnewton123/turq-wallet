export interface SealedSessionEnvelope {
  keyB64: string;
  ivB64: string;
  ciphertextB64: string;
  expiresAt: number;
  autoLockMinutes: number;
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

export async function sealSessionPassphrase(
  passphrase: string,
  autoLockMinutes: number,
  now = Date.now(),
): Promise<SealedSessionEnvelope> {
  const keyBytes = crypto.getRandomValues(new Uint8Array(32));
  const ivBytes = crypto.getRandomValues(new Uint8Array(12));
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "AES-GCM" },
    false,
    ["encrypt"],
  );
  const plaintext = textEncoder.encode(passphrase);
  const cipherBuf = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: ivBytes },
    cryptoKey,
    plaintext,
  );
  plaintext.fill(0);

  const safeMinutes = Math.max(0, Math.min(240, Math.trunc(autoLockMinutes)));
  const expiresAt = safeMinutes === 0 ? 0 : now + safeMinutes * 60_000;

  const envelope: SealedSessionEnvelope = {
    keyB64: bytesToBase64(keyBytes),
    ivB64: bytesToBase64(ivBytes),
    ciphertextB64: bytesToBase64(new Uint8Array(cipherBuf)),
    expiresAt,
    autoLockMinutes: safeMinutes,
  };
  keyBytes.fill(0);
  return envelope;
}

export async function unsealSessionPassphrase(
  envelope: SealedSessionEnvelope | null | undefined,
  now = Date.now(),
): Promise<{ passphrase: string; autoLockMinutes: number; expiresAt: number } | null> {
  if (!envelope || typeof envelope.ciphertextB64 !== "string") {
    return null;
  }
  if (envelope.expiresAt > 0 && now >= envelope.expiresAt) {
    return null;
  }
  try {
    const keyBytes = base64ToBytes(envelope.keyB64);
    const ivBytes = base64ToBytes(envelope.ivB64);
    const ciphertext = base64ToBytes(envelope.ciphertextB64);
    const cryptoKey = await crypto.subtle.importKey(
      "raw",
      keyBytes,
      { name: "AES-GCM" },
      false,
      ["decrypt"],
    );
    const plainBuf = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: ivBytes },
      cryptoKey,
      ciphertext,
    );
    keyBytes.fill(0);
    const passphrase = textDecoder.decode(new Uint8Array(plainBuf));
    new Uint8Array(plainBuf).fill(0);
    return {
      passphrase,
      autoLockMinutes: envelope.autoLockMinutes,
      expiresAt: envelope.expiresAt,
    };
  } catch {
    return null;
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
