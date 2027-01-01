interface DecodedRoomInvite {
  room: string;
  password: string;
}

/**
 * Compact QR payload format:
 *   mastur:<url-encoded room>,<url-encoded password>
 * Much smaller than verbose JSON, producing fewer QR modules
 * that are far larger and easier for phone cameras to scan.
 */
export function encodeRoomInvite(room: string, password: string): string {
  return `mastur:${encodeURIComponent(room)},${encodeURIComponent(password)}`;
}

export function parseRoomInvite(raw: string): DecodedRoomInvite | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Compact format: mastur:<url-encoded room>,<url-encoded password>
  if (trimmed.startsWith('mastur:')) {
    const rest = trimmed.slice(7);
    const sep = rest.indexOf(',');
    if (sep > 0) {
      try {
        const room = decodeURIComponent(rest.slice(0, sep)).trim();
        const password = decodeURIComponent(rest.slice(sep + 1));
        if (room && password) return { room, password };
      } catch {
        return null;
      }
    }
  }

  return null;
}

export async function renderQrToCanvas(
  canvas: HTMLCanvasElement,
  data: string,
  size = 320
): Promise<void> {
  const QRCode = await import('qrcode');
  await QRCode.toCanvas(canvas, data, {
    width: size,
    margin: 4,
    errorCorrectionLevel: 'L',
    color: {
      dark: '#000000',
      light: '#ffffff',
    },
  });
}

export async function decodeQrFromImageData(imageData: ImageData): Promise<string | null> {
  const jsQR = (await import('jsqr')).default;
  const result = jsQR(imageData.data, imageData.width, imageData.height, {
    inversionAttempts: 'dontInvert',
  });
  return result?.data ?? null;
}

export async function decodeQrFromFile(file: File): Promise<string | null> {
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0);
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return decodeQrFromImageData(imageData);
  } finally {
    bitmap.close();
  }
}
