import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { probeDb, type ProbeItem, type ProbePhoto } from '../probes/db';
import {
  buildBackupZipBytes,
  hasValidImageMagicBytes,
  isSafeZipEntryPath,
  parseAndValidateBackupZip,
} from '../probes/zipBackup';

function makeValidWebpBytes(): Uint8Array {
  // Cabecera válida RIFF....WEBP + bytes dummy
  return new Uint8Array([
    0x52, 0x49, 0x46, 0x46, // RIFF
    0x10, 0x00, 0x00, 0x00, // size
    0x57, 0x45, 0x42, 0x50, // WEBP
    0x56, 0x50, 0x38, 0x20, // VP8
    0x04, 0x00, 0x00, 0x00,
    0xaa, 0xbb, 0xcc, 0xdd,
  ]);
}

function makeValidJpegBytes(): Uint8Array {
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
}

describe('Respaldo portátil .zip (fflate + seguridad)', () => {
  beforeEach(async () => {
    await probeDb.probe_items.clear();
    await probeDb.probe_photos.clear();
  });

  it('valida magic bytes de WebP y JPEG y rechaza firmas falsas', () => {
    expect(hasValidImageMagicBytes(makeValidWebpBytes(), 'image/webp')).toBe(true);
    expect(hasValidImageMagicBytes(makeValidJpegBytes(), 'image/jpeg')).toBe(true);
    expect(hasValidImageMagicBytes(new Uint8Array([0x3c, 0x73, 0x76, 0x67]), 'image/webp')).toBe(false);
    expect(hasValidImageMagicBytes(makeValidJpegBytes(), 'image/webp')).toBe(false);
  });

  it('valida rutas permitidas y rechaza Zip-Slip', () => {
    expect(isSafeZipEntryPath('manifest.json')).toBe(true);
    expect(isSafeZipEntryPath('data.json')).toBe(true);
    expect(isSafeZipEntryPath('photos/item-01.webp')).toBe(true);
    expect(isSafeZipEntryPath('../evil.json')).toBe(false);
    expect(isSafeZipEntryPath('/etc/passwd')).toBe(false);
    expect(isSafeZipEntryPath('photos\\evil.webp')).toBe(false);
    expect(isSafeZipEntryPath('photos/script.svg')).toBe(false);
  });

  it('realiza round-trip completo verificando SHA-256 y Blobs WebP', async () => {
    const webpBytes = makeValidWebpBytes();
    const copy = new Uint8Array(webpBytes.byteLength);
    copy.set(webpBytes);
    const items: ProbeItem[] = [
      {
        id: 'prod-1',
        name: 'Harina PAN 1kg',
        barcode: '7591000000012',
        price_usd_scaled: 12500,
        photo_hash: '0123456789abcdef',
        created_at: '2026-12-11T12:00:00Z',
      },
    ];
    const photos: ProbePhoto[] = [
      {
        item_id: 'prod-1',
        photo_hash: '0123456789abcdef',
        blob: new Blob([copy.buffer], { type: 'image/webp' }),
        mime_type: 'image/webp',
        byte_size: webpBytes.byteLength,
        updated_at: '2026-12-11T12:00:00Z',
      },
    ];

    const exported = await buildBackupZipBytes(items, photos);
    const restored = await parseAndValidateBackupZip(exported.zipBytes);

    expect(restored.items).toHaveLength(1);
    expect(restored.items[0]?.name).toBe('Harina PAN 1kg');
    expect(restored.photos).toHaveLength(1);
    expect(restored.photos[0]?.mime_type).toBe('image/webp');
    expect(restored.photos[0]?.byte_size).toBe(webpBytes.byteLength);
  });

  it('rechaza un .zip si data.json fue alterado en 1 byte (SHA-256)', async () => {
    const dataBytes = strToU8(JSON.stringify({ items: [], photo_meta: [] }));
    const manifestBytes = strToU8(
      JSON.stringify({
        schema_version: 1,
        app_version: '0.5.0',
        exported_at: '2026-12-11T12:00:00Z',
        counts: { items: 0, photos: 0 },
        sha256_data: '0000000000000000000000000000000000000000000000000000000000000000',
      }),
    );
    const badZip = zipSync({
      'manifest.json': manifestBytes,
      'data.json': dataBytes,
    });

    await expect(parseAndValidateBackupZip(badZip)).rejects.toThrow(/SHA-256/i);
  });

  it('rechaza Zip-Slip con ruta ../', async () => {
    const badZip = zipSync({
      '../escape.txt': strToU8('malicious'),
    });
    await expect(parseAndValidateBackupZip(badZip)).rejects.toThrow(/Zip-Slip|insegura/i);
  });

  it('rechaza foto mayor a 500 KB (defensa anti Zip-Bomb)', async () => {
    const oversized = new Uint8Array(501 * 1024);
    const badZip = zipSync({
      'manifest.json': strToU8('{}'),
      'data.json': strToU8('{}'),
      'photos/huge.webp': [oversized, { level: 6 }],
    });
    await expect(parseAndValidateBackupZip(badZip)).rejects.toThrow(/500 KB/i);
  });

  it('rechaza foto con magic bytes falsificados', async () => {
    const dataObj = {
      items: [
        {
          id: 'fake-1',
          name: 'Fake',
          barcode: null,
          price_usd_scaled: 10000,
          photo_hash: 'aaaa',
          created_at: '2026-12-11T12:00:00Z',
        },
      ],
      photo_meta: [{ item_id: 'fake-1', photo_hash: 'aaaa', mime_type: 'image/webp', ext: 'webp' }],
    };
    const dataBytes = strToU8(JSON.stringify(dataObj));
    const digest = await crypto.subtle.digest('SHA-256', dataBytes);
    const sha = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');

    const zip = zipSync({
      'manifest.json': strToU8(
        JSON.stringify({
          schema_version: 1,
          app_version: '0.5.0',
          exported_at: '2026-12-11T12:00:00Z',
          counts: { items: 1, photos: 1 },
          sha256_data: sha,
        }),
      ),
      'data.json': dataBytes,
      'photos/fake-1.webp': strToU8('<html>not a webp</html>'),
    });

    await expect(parseAndValidateBackupZip(zip)).rejects.toThrow(/magic bytes/i);
  });

  it('rechaza claves __proto__ en data.json', async () => {
    const rawJson = '{"items":[],"photo_meta":[],"__proto__":{"polluted":true}}';
    const dataBytes = strToU8(rawJson);
    const digest = await crypto.subtle.digest('SHA-256', dataBytes);
    const sha = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');

    const zip = zipSync({
      'manifest.json': strToU8(
        JSON.stringify({
          schema_version: 1,
          app_version: '0.5.0',
          exported_at: '2026-12-11T12:00:00Z',
          counts: { items: 0, photos: 0 },
          sha256_data: sha,
        }),
      ),
      'data.json': dataBytes,
    });

    await expect(parseAndValidateBackupZip(zip)).rejects.toThrow(/Clave prohibida/i);
  });
});
