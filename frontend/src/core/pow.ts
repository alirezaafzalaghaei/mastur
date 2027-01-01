import { translate } from '../i18n/translate.ts';

export interface PowChallenge {
  challenge: string;
  ts: number;
  sig: string;
  bits: number;
}

export function leadingZeroBits(bytes: Uint8Array): number {
  let zeros = 0;
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i];
    if (byte === 0) {
      zeros += 8;
      continue;
    }
    for (let bit = 7; bit >= 0; bit--) {
      if ((byte & (1 << bit)) !== 0) return zeros;
      zeros++;
    }
  }
  return zeros;
}

export async function solvePow(
  challenge: string,
  bits: number,
  signal?: AbortSignal
): Promise<string> {
  if (bits <= 0) return '0';
  const encoder = new TextEncoder();
  const prefix = `${challenge}:`;
  let nonce = 0;
  while (true) {
    if (signal?.aborted) {
      throw new DOMException(translate('errors.powAborted'), 'AbortError');
    }
    const input = encoder.encode(prefix + nonce);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', input));
    if (leadingZeroBits(digest) >= bits) {
      return String(nonce);
    }
    nonce++;
  }
}

export function solvePowInWorker(
  challenge: string,
  bits: number,
  signal?: AbortSignal
): Promise<string> {
  if (bits <= 0) return Promise.resolve('0');
  if (typeof Worker === 'undefined') {
    return solvePow(challenge, bits, signal);
  }
  return new Promise<string>((resolve, reject) => {
    const worker = new Worker(new URL('./pow.worker.ts', import.meta.url), {
      type: 'module',
    });

    const cleanup = () => {
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
      worker.terminate();
    };

    const onAbort = () => {
      cleanup();
      reject(new DOMException(translate('errors.powAborted'), 'AbortError'));
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    worker.onmessage = (event: MessageEvent<{ nonce?: string; error?: string }>) => {
      cleanup();
      if (event.data.error) {
        reject(new Error(event.data.error));
      } else {
        resolve(event.data.nonce ?? '0');
      }
    };

    worker.onerror = (err) => {
      cleanup();
      reject(new Error(err.message || translate('errors.powWorker')));
    };

    worker.postMessage({ challenge, bits });
  });
}
