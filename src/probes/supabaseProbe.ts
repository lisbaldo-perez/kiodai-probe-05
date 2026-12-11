import type { SupabaseClient } from '@supabase/supabase-js';
import { deleteProbeMeta, getProbeMeta, probeDb, setProbeMeta, type ProbeOutboxEntry } from './db';

const META_USER_ID = 'sb_cached_user_id';
const META_USER_EMAIL = 'sb_cached_user_email';
const META_LOGIN_AT = 'sb_login_at';

let cachedClient: SupabaseClient | null = null;

export interface CachedOfflineSession {
  userId: string;
  email: string;
  loginAtIso: string;
}

export interface SupabaseProbeConfig {
  url: string;
  anonKey: string;
}

export function getSupabaseConfig(): SupabaseProbeConfig {
  return {
    url: (import.meta.env.VITE_SUPABASE_URL as string | undefined) ?? '',
    anonKey: (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined) ?? '',
  };
}

export async function getSupabaseClient(): Promise<SupabaseClient> {
  if (cachedClient) return cachedClient;
  const { url, anonKey } = getSupabaseConfig();
  if (!url || !anonKey) {
    throw new Error('Faltan VITE_SUPABASE_URL o VITE_SUPABASE_ANON_KEY en .env.local');
  }
  const { createClient } = await import('@supabase/supabase-js');
  cachedClient = createClient(url, anonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: navigator.onLine,
      detectSessionInUrl: false,
    },
  });
  return cachedClient;
}

export async function readCachedOfflineSession(): Promise<CachedOfflineSession | null> {
  const [userId, email, loginAtIso] = await Promise.all([
    getProbeMeta(META_USER_ID),
    getProbeMeta(META_USER_EMAIL),
    getProbeMeta(META_LOGIN_AT),
  ]);
  if (!userId || !email || !loginAtIso) return null;
  return { userId, email, loginAtIso };
}

/**
 * Aplica el blindaje de sesión offline de SPEC.md § 5.3:
 * - Si arranca sin red, pausa autoRefreshToken y no bloquea la app.
 * - Al volver online, reanuda autoRefreshToken y dispara callback de sincronización.
 */
export async function attachOfflineAuthLifecycle(
  onOnlineFlush: () => void,
  onRefreshTokenRevoked: (msg: string) => void,
): Promise<() => void> {
  const client = await getSupabaseClient();

  if (!navigator.onLine) {
    await client.auth.stopAutoRefresh();
  }

  const handleOffline = () => {
    void client.auth.stopAutoRefresh();
  };

  const handleOnline = () => {
    void client.auth.startAutoRefresh().then(() => {
      onOnlineFlush();
    });
  };

  const { data: sub } = client.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_OUT' && navigator.onLine) {
      // No borramos Dexie nunca automáticamente; solo avisamos si fue inesperado
      onRefreshTokenRevoked('Sesión remota cerrada o vencida. Tus datos locales siguen intactos.');
    }
  });

  window.addEventListener('offline', handleOffline);
  window.addEventListener('online', handleOnline);

  return () => {
    window.removeEventListener('offline', handleOffline);
    window.removeEventListener('online', handleOnline);
    sub.subscription.unsubscribe();
  };
}

export async function signInAssisted(email: string, password: string): Promise<CachedOfflineSession> {
  const client = await getSupabaseClient();
  const { data, error } = await client.auth.signInWithPassword({
    email: email.trim(),
    password,
  });
  if (error || !data.user) {
    throw new Error(error?.message ?? 'No se pudo iniciar sesión');
  }
  const nowIso = new Date().toISOString();
  await Promise.all([
    setProbeMeta(META_USER_ID, data.user.id),
    setProbeMeta(META_USER_EMAIL, data.user.email ?? email.trim()),
    setProbeMeta(META_LOGIN_AT, nowIso),
  ]);
  return {
    userId: data.user.id,
    email: data.user.email ?? email.trim(),
    loginAtIso: nowIso,
  };
}

export async function signOutSafeKeepLocal(): Promise<void> {
  try {
    const client = await getSupabaseClient();
    await client.auth.signOut();
  } finally {
    await Promise.all([
      deleteProbeMeta(META_USER_ID),
      deleteProbeMeta(META_USER_EMAIL),
      deleteProbeMeta(META_LOGIN_AT),
    ]);
  }
}

export async function testRlsInsertAndSelect(userId: string): Promise<{
  insertedId: string;
  totalRowsRead: number;
  latencyMs: number;
}> {
  const t0 = performance.now();
  const client = await getSupabaseClient();
  const id = crypto.randomUUID();
  const payload = `probe-rls-${new Date().toISOString()}`;

  const { error: insertErr } = await client.from('probe_entries').insert({
    id,
    user_id: userId,
    payload,
  });
  if (insertErr) {
    throw new Error(`INSERT RLS falló: ${insertErr.message}`);
  }

  const { data, error: selectErr } = await client
    .from('probe_entries')
    .select('id, payload, created_at')
    .order('created_at', { ascending: false })
    .limit(10);

  if (selectErr) {
    throw new Error(`SELECT RLS falló: ${selectErr.message}`);
  }

  return {
    insertedId: id,
    totalRowsRead: data?.length ?? 0,
    latencyMs: Math.round(performance.now() - t0),
  };
}

export async function testPrivateStorageWebp(
  userId: string,
  sampleBlob: Blob,
): Promise<{
  storagePath: string;
  uploadedBytes: number;
  downloadedBytes: number;
  downloadedBlob: Blob;
  latencyMs: number;
}> {
  const t0 = performance.now();
  const client = await getSupabaseClient();
  const ext = sampleBlob.type === 'image/jpeg' ? 'jpg' : 'webp';
  const storagePath = `${userId}/probe_${Date.now()}.${ext}`;

  const { error: upErr } = await client.storage.from('probe-photos').upload(storagePath, sampleBlob, {
    contentType: sampleBlob.type || 'image/webp',
    cacheControl: '31536000',
    upsert: true,
  });
  if (upErr) {
    throw new Error(`Subida Storage privado falló: ${upErr.message}`);
  }

  const { data: downloadedBlob, error: downErr } = await client.storage
    .from('probe-photos')
    .download(storagePath);

  if (downErr || !downloadedBlob) {
    throw new Error(`Descarga Storage privado falló: ${downErr?.message ?? 'sin datos'}`);
  }

  return {
    storagePath,
    uploadedBytes: sampleBlob.size,
    downloadedBytes: downloadedBlob.size,
    downloadedBlob,
    latencyMs: Math.round(performance.now() - t0),
  };
}

export async function queueOfflineProbeEntry(userId: string, note: string): Promise<ProbeOutboxEntry> {
  const entry: ProbeOutboxEntry = {
    id: crypto.randomUUID(),
    user_id: userId,
    payload: note,
    created_at: new Date().toISOString(),
    synced_at: null,
    attempts: 0,
    last_error: null,
  };
  await probeDb.probe_outbox.put(entry);
  return entry;
}

export async function listOutboxEntries(): Promise<ProbeOutboxEntry[]> {
  return probeDb.probe_outbox.orderBy('created_at').reverse().toArray();
}

/**
 * Envía los registros pendientes del outbox local a public.probe_entries con UPSERT idempotente.
 */
export async function flushProbeOutbox(): Promise<{
  synced: number;
  pending: number;
  authExpiredWarning: string | null;
}> {
  const all = await probeDb.probe_outbox.toArray();
  const pendingRows = all.filter((r) => r.synced_at === null);
  if (pendingRows.length === 0) {
    return { synced: 0, pending: 0, authExpiredWarning: null };
  }
  if (!navigator.onLine) {
    return { synced: 0, pending: pendingRows.length, authExpiredWarning: null };
  }

  const client = await getSupabaseClient();
  // Intentar refrescar sesión al volver online (>65 min con JWT vencido)
  const { error: sessionErr } = await client.auth.getSession();
  if (sessionErr && sessionErr.message.toLowerCase().includes('refresh_token')) {
    return {
      synced: 0,
      pending: pendingRows.length,
      authExpiredWarning: 'Sesión vencida (refresh_token_not_found). Datos locales intactos; vuelve a iniciar sesión.',
    };
  }

  let synced = 0;
  let authExpiredWarning: string | null = null;

  for (const row of pendingRows) {
    const { error } = await client.from('probe_entries').upsert(
      {
        id: row.id,
        user_id: row.user_id,
        payload: row.payload,
        created_at: row.created_at,
      },
      { onConflict: 'id' },
    );

    if (error) {
      const msg = error.message;
      await probeDb.probe_outbox.update(row.id, {
        attempts: row.attempts + 1,
        last_error: msg,
      });
      if (msg.toLowerCase().includes('jwt') || msg.toLowerCase().includes('refresh')) {
        authExpiredWarning = `Error de sesión al sincronizar (${msg}). Tus datos locales siguen guardados.`;
      }
    } else {
      await probeDb.probe_outbox.update(row.id, {
        synced_at: new Date().toISOString(),
        attempts: row.attempts + 1,
        last_error: null,
      });
      synced += 1;
    }
  }

  return {
    synced,
    pending: pendingRows.length - synced,
    authExpiredWarning,
  };
}
