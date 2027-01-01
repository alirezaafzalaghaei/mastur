import { KEYS, readString, removeKey, writeString } from './storage';

const PRF_SALT_BYTES = 32;
const PRF_MIN_OUTPUT_BYTES = 16;

interface StoredPinWrap {
  salt: string;
  cipher: string;
}

interface PrfExtensionResults {
  prf?: {
    enabled?: boolean;
    results?: { first?: ArrayBuffer };
  };
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(str: string): Uint8Array {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(str.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function parseStoredWrap(raw: string | null): StoredPinWrap | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredPinWrap> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (
      typeof parsed.salt !== 'string' ||
      typeof parsed.cipher !== 'string' ||
      !parsed.salt ||
      !parsed.cipher
    ) {
      return null;
    }
    return { salt: parsed.salt, cipher: parsed.cipher };
  } catch {
    return null;
  }
}

function prfExtension(salt: Uint8Array): AuthenticationExtensionsClientInputs {
  return {
    prf: { eval: { first: salt as BufferSource } },
  } as unknown as AuthenticationExtensionsClientInputs;
}

function readPrfExtension(cred: PublicKeyCredential): PrfExtensionResults | null {
  try {
    return (cred.getClientExtensionResults?.() ?? null) as unknown as PrfExtensionResults | null;
  } catch {
    return null;
  }
}

function readPrfOutput(cred: PublicKeyCredential): Uint8Array | null {
  const first = readPrfExtension(cred)?.prf?.results?.first;
  if (!first) return null;
  const bytes = new Uint8Array(first);
  return bytes.byteLength >= PRF_MIN_OUTPUT_BYTES ? bytes : null;
}

async function deriveWrapKey(prfOutput: Uint8Array): Promise<CryptoKey> {
  const domain = new TextEncoder().encode('mastur-bio-wrap');
  const combined = new Uint8Array(prfOutput.byteLength + domain.length);
  combined.set(prfOutput, 0);
  combined.set(domain, prfOutput.byteLength);
  const digest = await crypto.subtle.digest('SHA-256', combined);
  return crypto.subtle.importKey('raw', digest, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function encryptPin(pin: string, wrapKey: CryptoKey): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(pin);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, wrapKey, encoded));
  const combined = new Uint8Array(iv.length + ct.length);
  combined.set(iv, 0);
  combined.set(ct, iv.length);
  return bytesToBase64Url(combined);
}

async function decryptPin(cipher: string, wrapKey: CryptoKey): Promise<string> {
  const combined = base64UrlToBytes(cipher);
  if (combined.length < 12 + 16) throw new Error('Invalid wrapped PIN');
  const iv = combined.slice(0, 12);
  const ct = combined.slice(12);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, wrapKey, ct);
  return new TextDecoder().decode(plain);
}

export async function isBiometricSupported(): Promise<boolean> {
  if (typeof window === 'undefined' || !window.PublicKeyCredential || !navigator.credentials) {
    return false;
  }
  try {
    if (typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === 'function') {
      return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
    }
    return true;
  } catch {
    return false;
  }
}

export function hasBiometricCredential(): boolean {
  return Boolean(readString(KEYS.biometricCredId) && parseStoredWrap(readString(KEYS.biometricPin)));
}

export function wasBiometricAsked(): boolean {
  return readString(KEYS.biometricAsked) === '1';
}

export function markBiometricAsked(): void {
  writeString(KEYS.biometricAsked, '1');
}

export function clearBiometric(): boolean {
  return removeKey(KEYS.biometricCredId) && removeKey(KEYS.biometricPin);
}

async function evaluatePrf(
  credId: Uint8Array,
  salt: Uint8Array
): Promise<{ assertion: PublicKeyCredential; output: Uint8Array } | null> {
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const assertion = (await navigator.credentials.get({
    publicKey: {
      challenge,
      allowCredentials: [{ type: 'public-key', id: credId as BufferSource }],
      userVerification: 'required',
      timeout: 60000,
      extensions: prfExtension(salt),
    },
  })) as PublicKeyCredential | null;
  if (!assertion) return null;
  const output = readPrfOutput(assertion);
  return output ? { assertion, output } : null;
}

export async function registerBiometric(pin: string, userName = 'mastur-user'): Promise<boolean> {
  if (!(await isBiometricSupported())) return false;
  try {
    const salt = crypto.getRandomValues(new Uint8Array(PRF_SALT_BYTES));
    const challenge = crypto.getRandomValues(new Uint8Array(32));
    const userId = crypto.getRandomValues(new Uint8Array(16));

    const cred = (await navigator.credentials.create({
      publicKey: {
        challenge,
        rp: { name: 'Mastur' },
        user: {
          id: userId,
          name: userName,
          displayName: userName,
        },
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 },
        ],
        authenticatorSelection: {
          authenticatorAttachment: 'platform',
          userVerification: 'required',
          residentKey: 'preferred',
        },
        timeout: 60000,
        extensions: prfExtension(salt),
      },
    })) as PublicKeyCredential | null;

    if (!cred) return false;
    const credId = new Uint8Array(cred.rawId);
    let prfOutput = readPrfOutput(cred);
    if (!prfOutput) {
      const results = readPrfExtension(cred);
      if (results?.prf?.enabled !== true) return false;
      const evaluated = await evaluatePrf(credId, salt);
      if (!evaluated) return false;
      prfOutput = evaluated.output;
    }
    if (!prfOutput) return false;

    const wrapKey = await deriveWrapKey(prfOutput);
    const cipher = await encryptPin(pin, wrapKey);
    const stored: StoredPinWrap = {
      salt: bytesToBase64Url(salt),
      cipher,
    };
    writeString(KEYS.biometricCredId, bytesToBase64Url(credId));
    writeString(KEYS.biometricPin, JSON.stringify(stored));
    markBiometricAsked();
    return true;
  } catch {
    return false;
  }
}

export async function verifyBiometricAndGetPin(): Promise<string | null> {
  const credIdB64 = readString(KEYS.biometricCredId);
  const stored = parseStoredWrap(readString(KEYS.biometricPin));
  if (!credIdB64 || !stored) return null;

  try {
    const credId = base64UrlToBytes(credIdB64);
    const salt = base64UrlToBytes(stored.salt);
    const evaluated = await evaluatePrf(credId, salt);
    if (!evaluated) return null;
    const assertionId = new Uint8Array(evaluated.assertion.rawId);
    if (
      assertionId.length !== credId.length ||
      assertionId.some((byte, index) => byte !== credId[index])
    ) {
      return null;
    }
    const wrapKey = await deriveWrapKey(evaluated.output);
    return await decryptPin(stored.cipher, wrapKey);
  } catch {
    return null;
  }
}
