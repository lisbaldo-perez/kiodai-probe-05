export interface ProcessedPhotoResult {
  blob: Blob;
  mimeType: 'image/webp' | 'image/jpeg';
  byteSize: number;
  photoHash: string;
  originalWidth: number;
  originalHeight: number;
  originalBytes: number;
  targetSize: number;
  elapsedMs: number;
}

export async function sha256Hex(buffer: ArrayBuffer | Uint8Array): Promise<string> {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function shortPhotoHash(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const full = await sha256Hex(buf);
  return full.slice(0, 16);
}

function canvasToBlob(canvas: HTMLCanvasElement, mime: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((b) => resolve(b), mime, quality);
  });
}

/**
 * Procesa una foto de cámara vertical u horizontal en un recorte cuadrado centrado
 * de 280x280 px en WebP (calidad 0.76) con fallback JPEG (0.80), liberando memoria inmediatamente.
 */
export async function compressToSquare280(file: File): Promise<ProcessedPhotoResult> {
  const t0 = performance.now();
  const targetSize = 280;

  let bitmap: ImageBitmap | null = null;
  const canvas = document.createElement('canvas');
  canvas.width = targetSize;
  canvas.height = targetSize;

  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const originalWidth = bitmap.width;
    const originalHeight = bitmap.height;

    const side = Math.min(originalWidth, originalHeight);
    const sx = Math.floor((originalWidth - side) / 2);
    const sy = Math.floor((originalHeight - side) / 2);

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('No se pudo obtener contexto 2D del canvas');
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, targetSize, targetSize);

    let blob = await canvasToBlob(canvas, 'image/webp', 0.76);
    let mimeType: 'image/webp' | 'image/jpeg' = 'image/webp';

    if (!blob || blob.type !== 'image/webp') {
      blob = await canvasToBlob(canvas, 'image/jpeg', 0.8);
      mimeType = 'image/jpeg';
    }

    if (!blob) {
      throw new Error('El navegador no pudo codificar la imagen');
    }

    const photoHash = await shortPhotoHash(blob);
    const elapsedMs = Math.round(performance.now() - t0);

    return {
      blob,
      mimeType,
      byteSize: blob.size,
      photoHash,
      originalWidth,
      originalHeight,
      originalBytes: file.size,
      targetSize,
      elapsedMs,
    };
  } finally {
    bitmap?.close();
    canvas.width = 0;
    canvas.height = 0;
  }
}
