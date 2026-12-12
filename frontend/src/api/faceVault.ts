/**
 * Zero-knowledge client-side AES-GCM encryption for cross-device face-scan sync.
 * The password-derived key stays only on the user's devices; the server only ever stores
 * opaque ciphertext (`users.face_vault`) and cannot read, decrypt, or search it.
 */

const VAULT_KEY_STORAGE = "pv_vault_key";

function toB64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function fromB64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const buf = new ArrayBuffer(bin.length);
  const out = new Uint8Array(buf);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function subtle(): SubtleCrypto | null {
  return typeof crypto !== "undefined" && crypto.subtle ? crypto.subtle : null;
}

/** Derive a deterministic 256-bit AES-GCM key from (username, password) and keep it locally on this device. */
export async function deriveAndStoreVaultKey(username: string, password: string): Promise<void> {
  const s = subtle();
  if (!s) return;
  try {
    const enc = new TextEncoder();
    const baseKey = await s.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
    const salt = enc.encode(`photoval-face-vault:v1:${username.trim().toLowerCase()}`);
    const bits = await s.deriveBits(
      { name: "PBKDF2", salt, iterations: 100_000, hash: "SHA-256" },
      baseKey,
      256,
    );
    localStorage.setItem(VAULT_KEY_STORAGE, toB64(new Uint8Array(bits)));
  } catch {
    /* ignore storage/crypto failure */
  }
}

export function clearVaultKey(): void {
  try {
    localStorage.removeItem(VAULT_KEY_STORAGE);
  } catch {
    /* ignore */
  }
}

async function loadCryptoKey(): Promise<CryptoKey | null> {
  const s = subtle();
  if (!s) return null;
  try {
    const raw = localStorage.getItem(VAULT_KEY_STORAGE);
    if (!raw) return null;
    return await s.importKey("raw", fromB64(raw), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  } catch {
    return null;
  }
}

export async function encryptFaceVault(vectors: number[][]): Promise<string | null> {
  const s = subtle();
  const key = await loadCryptoKey();
  if (!s || !key) return null;
  try {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plain = new TextEncoder().encode(JSON.stringify({ vectors }));
    const ct = await s.encrypt({ name: "AES-GCM", iv }, key, plain);
    return `v1:${toB64(iv)}:${toB64(new Uint8Array(ct))}`;
  } catch {
    return null;
  }
}

export async function decryptFaceVault(vault: string | null | undefined): Promise<number[][] | null> {
  if (!vault || !vault.startsWith("v1:")) return null;
  const s = subtle();
  const key = await loadCryptoKey();
  if (!s || !key) return null;
  try {
    const parts = vault.split(":");
    if (parts.length !== 3) return null;
    const iv = fromB64(parts[1]);
    const ct = fromB64(parts[2]);
    const plain = await s.decrypt({ name: "AES-GCM", iv }, key, ct);
    const parsed = JSON.parse(new TextDecoder().decode(plain)) as { vectors?: unknown };
    if (Array.isArray(parsed.vectors) && parsed.vectors.length > 0) {
      return parsed.vectors as number[][];
    }
    return null;
  } catch {
    return null;
  }
}
