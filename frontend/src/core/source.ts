/**
 * Detects whether mastur-release.zip is served next to the app (deployments
 * that keep the archive after extraction). Uses a lightweight HEAD request,
 * falling back to a ranged GET for servers that reject HEAD.
 */
export const SOURCE_ARCHIVE_URL = 'mastur-release.zip';

let cachedAvailable = false;
let inFlight: Promise<boolean> | null = null;

async function probeSourceArchive(): Promise<boolean> {
  if (typeof fetch !== 'function') return false;
  const common: RequestInit = { cache: 'no-store', credentials: 'same-origin' };
  try {
    let res = await fetch(SOURCE_ARCHIVE_URL, { ...common, method: 'HEAD' });
    if (res.status === 405 || res.status === 501) {
      res = await fetch(SOURCE_ARCHIVE_URL, {
        ...common,
        method: 'GET',
        headers: { Range: 'bytes=0-0' },
      });
    }
    if (!res.ok) return false;
    const type = (res.headers.get('Content-Type') ?? '').toLowerCase();
    return !type.includes('text/html');
  } catch {
    return false;
  }
}

export async function hasSourceArchive(): Promise<boolean> {
  if (cachedAvailable) return true;
  if (!inFlight) {
    inFlight = probeSourceArchive()
      .then((ok) => {
        if (ok) cachedAvailable = true;
        return ok;
      })
      .finally(() => {
        inFlight = null;
      });
  }
  return inFlight;
}
