import Dexie, { type Table } from 'dexie';

export interface ProbeItem {
  id: string;
  name: string;
  barcode: string | null;
  price_usd_scaled: number;
  photo_hash: string | null;
  created_at: string;
}

export interface ProbePhoto {
  item_id: string;
  photo_hash: string;
  blob: Blob;
  mime_type: 'image/webp' | 'image/jpeg';
  byte_size: number;
  updated_at: string;
}

export interface ProbeMeta {
  key: string;
  value: string;
  updated_at: string;
}

export interface ProbeOutboxEntry {
  id: string;
  user_id: string;
  payload: string;
  created_at: string;
  synced_at: string | null;
  attempts: number;
  last_error: string | null;
}

class ProbeDatabase extends Dexie {
  probe_items!: Table<ProbeItem, string>;
  probe_photos!: Table<ProbePhoto, string>;
  probe_meta!: Table<ProbeMeta, string>;
  probe_outbox!: Table<ProbeOutboxEntry, string>;

  constructor() {
    super('kiodai_probe_05_db');
    this.version(1).stores({
      probe_items: 'id, barcode, created_at',
      probe_photos: 'item_id, photo_hash',
      probe_meta: 'key',
      probe_outbox: 'id, synced_at, created_at',
    });
  }
}

export const probeDb = new ProbeDatabase();

export async function setProbeMeta(key: string, value: string): Promise<void> {
  await probeDb.probe_meta.put({
    key,
    value,
    updated_at: new Date().toISOString(),
  });
}

export async function getProbeMeta(key: string): Promise<string | null> {
  const row = await probeDb.probe_meta.get(key);
  return row ? row.value : null;
}

export async function deleteProbeMeta(key: string): Promise<void> {
  await probeDb.probe_meta.delete(key);
}
