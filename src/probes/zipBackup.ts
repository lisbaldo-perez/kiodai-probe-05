import { probeDb, type ProbeItem, type ProbePhoto } from './db';
import { sha256Hex, shortPhotoHash } from './photo';

const MAX_ZIP_TOTAL_UNCOMPRESSED = 50 * 1024 * 1024; // 50 MB
const MAX_DATA_JSON_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_SINGLE_PHOTO_BYTES = 500 * 1024; // 500 KB
const MAX_MANIFEST_BYTES = 64 * 1024; // 64 KB
const SUPPORTED_SCHEMA_VERSION = 1;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export interface ZipManifest {
  schema_version: number;
  app_version: string;
  exported_at: string;
  counts: {
    items: number;
    photos: number;
  };
  sha256_data: string;
}

export interface ZipPhotoMeta {
  item_id: string;
  photo_hash: string;
  mime_type: 'image/webp' | 'image/jpeg';
  ext: 'webp' | 'jpg';
}

export interface ZipDataPayload {
  items: ProbeItem[];
  photo_meta: ZipPhotoMeta[];
}

export interface ExportZipResult {
  zipBytes: Uint8Array;
  fileName: string;
  manifest: ZipManifest;
  elapsedMs: number;
}

export interface ImportZipResult {
  manifest: ZipManifest;
  itemsRestored: number;
  photosRestored: number;
  elapsedMs: number;
}

function extFromMime(mime: 'image/webp' | 'image/jpeg'): 'webp' | 'jpg' {
  return mime === 'image/webp' ? 'webp' : 'jpg';
}

/**
 * Valida la firma binaria (magic bytes) de WebP (RIFF....WEBP) o JPEG (FF D8 FF).
 */
export function hasValidImageMagicBytes(
  bytes: Uint8Array,
  expectedMime: 'image/webp' | 'image/jpeg',
): boolean {
  if (expectedMime === 'image/webp') {
    if (bytes.byteLength < 12) return false;
    return (
      bytes[0] === 0x52 && // R
      bytes[1] === 0x49 && // I
      bytes[2] === 0x46 && // F
      bytes[3] === 0x46 && // F
      bytes[8] === 0x57 && // W
      bytes[9] === 0x45 && // E
      bytes[10] === 0x42 && // B
      bytes[11] === 0x50 // P
    );
  }
  if (expectedMime === 'image/jpeg') {
    if (bytes.byteLength < 3) return false;
    return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  return false;
}

/**
 * Valida rutas dentro del ZIP contra Zip-Slip y fuera de lista blanca.
 */
export function isSafeZipEntryPath(entryName: string): boolean {
  if (!entryName || entryName.includes('..') || entryName.includes('\\') || entryName.startsWith('/')) {
    return false;
  }
  if (entryName === 'manifest.json' || entryName === 'data.json') {
    return true;
  }
  return /^photos\/[a-zA-Z0-9_-]+\.(webp|jpg)$/.test(entryName);
}

/**
 * Parsea JSON bloqueando claves peligrosas (__proto__, constructor, prototype).
 */
export function safeJsonParse<T>(rawText: string): T {
  const parsed: unknown = JSON.parse(rawText, (key, value: unknown) => {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new Error(`Clave prohibida detectada en JSON: ${key}`);
    }
    return value;
  });
  return parsed as T;
}

/**
 * Genera 50 fotos dummy 280x280 WebP con textura/ruido realista (~14-22 KB c/u) y las guarda en Dexie.
 */
export async function seed50DummyPhotosInDexie(): Promise<{
  count: number;
  avgBytes: number;
  totalBytes: number;
  elapsedMs: number;
}> {
  const t0 = performance.now();
  const canvas = document.createElement('canvas');
  canvas.width = 280;
  canvas.height = 280;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('No se pudo inicializar Canvas 2D para fotos dummy');
  }

  const items: ProbeItem[] = [];
  const photos: ProbePhoto[] = [];
  let totalBytes = 0;

  try {
    for (let i = 1; i <= 50; i++) {
      const id = `dummy-${String(i).padStart(3, '0')}`;
      // Ruido determinístico en bloques de 4x4 para lograr ~14-22 KB reales en WebP 0.76
      const imgData = ctx.createImageData(280, 280);
      const data = imgData.data;
      let seed = (i * 2654435761) >>> 0;
      for (let y = 0; y < 280; y += 2) {
        for (let x = 0; x < 280; x += 2) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          const r = ((seed >>> 16) + i * 7) & 0xff;
          const g = ((seed >>> 8) + y) & 0xff;
          const b = (seed + x) & 0xff;
          for (let dy = 0; dy < 2; dy++) {
            for (let dx = 0; dx < 2; dx++) {
              const idx = ((y + dy) * 280 + (x + dx)) * 4;
              data[idx] = r;
              data[idx + 1] = g;
              data[idx + 2] = b;
              data[idx + 3] = 255;
            }
          }
        }
      }
      ctx.putImageData(imgData, 0, 0);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(16, 16, 140, 44);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 24px sans-serif';
      ctx.fillText(`#${String(i).padStart(2, '0')} 280px`, 26, 46);

      const blob = await new Promise<Blob | null>((resolve) => {
        canvas.toBlob((b) => resolve(b), 'image/webp', 0.76);
      });
      let finalBlob = blob;
      let mimeType: 'image/webp' | 'image/jpeg' = 'image/webp';
      if (!finalBlob || finalBlob.type !== 'image/webp') {
        finalBlob = await new Promise<Blob | null>((resolve) => {
          canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.8);
        });
        mimeType = 'image/jpeg';
      }
      if (!finalBlob) {
        throw new Error(`Fallo generando foto dummy #${i}`);
      }

      const photoHash = await shortPhotoHash(finalBlob);
      const now = new Date().toISOString();
      totalBytes += finalBlob.size;

      items.push({
        id,
        name: `Producto prueba ${i}`,
        barcode: `759000000${String(i).padStart(4, '0')}`,
        price_usd_scaled: 10000 + i * 500,
        photo_hash: photoHash,
        created_at: now,
      });
      photos.push({
        item_id: id,
        photo_hash: photoHash,
        blob: finalBlob,
        mime_type: mimeType,
        byte_size: finalBlob.size,
        updated_at: now,
      });
    }
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }

  await probeDb.transaction('rw', probeDb.probe_items, probeDb.probe_photos, async () => {
    await probeDb.probe_items.bulkPut(items);
    await probeDb.probe_photos.bulkPut(photos);
  });

  return {
    count: photos.length,
    avgBytes: Math.round(totalBytes / photos.length),
    totalBytes,
    elapsedMs: Math.round(performance.now() - t0),
  };
}

/**
 * Construye el paquete .zip en memoria con fflate (carga dinámica):
 * - manifest.json y data.json con deflate nivel 6
 * - photos/<id>.<ext> en modo STORE (nivel 0)
 */
export async function buildBackupZipBytes(
  items: ProbeItem[],
  photos: ProbePhoto[],
): Promise<ExportZipResult> {
  const t0 = performance.now();
  const { zipSync, strToU8 } = await import('fflate');

  const photoMeta: ZipPhotoMeta[] = photos.map((p) => ({
    item_id: p.item_id,
    photo_hash: p.photo_hash,
    mime_type: p.mime_type,
    ext: extFromMime(p.mime_type),
  }));

  const dataPayload: ZipDataPayload = {
    items,
    photo_meta: photoMeta,
  };
  const dataBytes = strToU8(JSON.stringify(dataPayload));
  const sha256Data = await sha256Hex(dataBytes);

  const nowIso = new Date().toISOString();
  const manifest: ZipManifest = {
    schema_version: SUPPORTED_SCHEMA_VERSION,
    app_version: '0.5.0-probe',
    exported_at: nowIso,
    counts: {
      items: items.length,
      photos: photos.length,
    },
    sha256_data: sha256Data,
  };
  const manifestBytes = strToU8(JSON.stringify(manifest, null, 2));

  const files: Record<string, [Uint8Array, { level: 0 | 6 }]> = {
    'manifest.json': [manifestBytes, { level: 6 }],
    'data.json': [dataBytes, { level: 6 }],
  };

  for (const photo of photos) {
    const ext = extFromMime(photo.mime_type);
    const bytes = new Uint8Array(await photo.blob.arrayBuffer());
    files[`photos/${photo.item_id}.${ext}`] = [bytes, { level: 0 }]; // STORE sin recomprimir
  }

  const zipBytes = zipSync(files);
  const datePart = nowIso.slice(0, 10);

  return {
    zipBytes,
    fileName: `kiodai-probe-${datePart}.zip`,
    manifest,
    elapsedMs: Math.round(performance.now() - t0),
  };
}

export async function exportDexieToZipDownload(): Promise<ExportZipResult> {
  const [items, photos] = await Promise.all([
    probeDb.probe_items.toArray(),
    probeDb.probe_photos.toArray(),
  ]);
  const result = await buildBackupZipBytes(items, photos);

  const copy = new Uint8Array(result.zipBytes.byteLength);
  copy.set(result.zipBytes);
  const blob = new Blob([copy.buffer], { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = result.fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);

  return result;
}

export interface ValidatedZipContents {
  manifest: ZipManifest;
  items: ProbeItem[];
  photos: ProbePhoto[];
}

/**
 * Valida y descomprime un .zip verificando:
 * 1. Anti Zip-Slip (rutas permitidas)
 * 2. Anti Zip-Bomb (límites pre y post descompresión)
 * 3. Sanitización JSON (__proto__/constructor)
 * 4. Verificación SHA-256 exacta de data.json
 * 5. Firma binaria (magic bytes) de cada foto WebP/JPEG
 */
export async function parseAndValidateBackupZip(zipBytes: Uint8Array): Promise<ValidatedZipContents> {
  const { unzipSync, strFromU8 } = await import('fflate');

  let declaredTotal = 0;
  let filterError: string | null = null;

  const unzipped = unzipSync(zipBytes, {
    filter(file) {
      if (filterError) return false;
      if (!isSafeZipEntryPath(file.name)) {
        filterError = `Ruta insegura o no permitida en .zip (Zip-Slip): ${file.name}`;
        return false;
      }
      if (file.name === 'manifest.json' && file.originalSize > MAX_MANIFEST_BYTES) {
        filterError = 'manifest.json excede el límite permitido (64 KB)';
        return false;
      }
      if (file.name === 'data.json' && file.originalSize > MAX_DATA_JSON_BYTES) {
        filterError = 'data.json excede el límite permitido (5 MB)';
        return false;
      }
      if (file.name.startsWith('photos/') && file.originalSize > MAX_SINGLE_PHOTO_BYTES) {
        filterError = `Foto excede límite de 500 KB: ${file.name}`;
        return false;
      }
      declaredTotal += file.originalSize;
      if (declaredTotal > MAX_ZIP_TOTAL_UNCOMPRESSED) {
        filterError = 'El archivo .zip excede el límite total de 50 MB descomprimidos';
        return false;
      }
      return true;
    },
  });

  if (filterError) {
    throw new Error(filterError);
  }

  // Verificar también tamaños reales post-descompresión (defensa contra headers falsificados)
  let actualTotal = 0;
  for (const [name, content] of Object.entries(unzipped)) {
    actualTotal += content.byteLength;
    if (actualTotal > MAX_ZIP_TOTAL_UNCOMPRESSED) {
      throw new Error('Tamaño real descomprimido excede 50 MB (Zip-Bomb)');
    }
    if (name === 'data.json' && content.byteLength > MAX_DATA_JSON_BYTES) {
      throw new Error('Tamaño real de data.json excede 5 MB');
    }
    if (name.startsWith('photos/') && content.byteLength > MAX_SINGLE_PHOTO_BYTES) {
      throw new Error(`Tamaño real de foto excede 500 KB: ${name}`);
    }
  }

  const manifestBytes = unzipped['manifest.json'];
  const dataBytes = unzipped['data.json'];
  if (!manifestBytes || !dataBytes) {
    throw new Error('El archivo .zip no contiene manifest.json o data.json');
  }

  const manifest = safeJsonParse<ZipManifest>(strFromU8(manifestBytes));
  if (
    !manifest ||
    typeof manifest !== 'object' ||
    manifest.schema_version !== SUPPORTED_SCHEMA_VERSION ||
    typeof manifest.sha256_data !== 'string'
  ) {
    throw new Error('manifest.json inválido o versión de esquema no soportada');
  }

  const computedSha = await sha256Hex(dataBytes);
  if (computedSha !== manifest.sha256_data) {
    throw new Error('Integridad SHA-256 fallida: el archivo está dañado o alterado');
  }

  const data = safeJsonParse<ZipDataPayload>(strFromU8(dataBytes));
  if (!data || !Array.isArray(data.items) || !Array.isArray(data.photo_meta)) {
    throw new Error('Estructura interna de data.json inválida');
  }

  const photos: ProbePhoto[] = [];
  const nowIso = new Date().toISOString();
  for (const meta of data.photo_meta) {
    if (
      !meta ||
      typeof meta.item_id !== 'string' ||
      (meta.mime_type !== 'image/webp' && meta.mime_type !== 'image/jpeg')
    ) {
      throw new Error('Metadato de foto inválido en data.json');
    }
    const ext = extFromMime(meta.mime_type);
    const entryKey = `photos/${meta.item_id}.${ext}`;
    const photoBytes = unzipped[entryKey];
    if (!photoBytes) {
      throw new Error(`Falta archivo de foto declarado en copia: ${entryKey}`);
    }
    if (!hasValidImageMagicBytes(photoBytes, meta.mime_type)) {
      throw new Error(`Firma binaria (magic bytes) inválida para ${entryKey} (${meta.mime_type})`);
    }
    const copy = new Uint8Array(photoBytes.byteLength);
    copy.set(photoBytes);
    photos.push({
      item_id: meta.item_id,
      photo_hash: meta.photo_hash,
      blob: new Blob([copy.buffer], { type: meta.mime_type }),
      mime_type: meta.mime_type,
      byte_size: photoBytes.byteLength,
      updated_at: nowIso,
    });
  }

  return {
    manifest,
    items: data.items,
    photos,
  };
}

export async function importBackupZipIntoDexie(file: File): Promise<ImportZipResult> {
  const t0 = performance.now();
  const buffer = await file.arrayBuffer();
  const validated = await parseAndValidateBackupZip(new Uint8Array(buffer));

  await probeDb.transaction('rw', probeDb.probe_items, probeDb.probe_photos, async () => {
    await probeDb.probe_items.clear();
    await probeDb.probe_photos.clear();
    if (validated.items.length > 0) {
      await probeDb.probe_items.bulkPut(validated.items);
    }
    if (validated.photos.length > 0) {
      await probeDb.probe_photos.bulkPut(validated.photos);
    }
  });

  return {
    manifest: validated.manifest,
    itemsRestored: validated.items.length,
    photosRestored: validated.photos.length,
    elapsedMs: Math.round(performance.now() - t0),
  };
}
