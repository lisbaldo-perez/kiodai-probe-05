import { getProbeMeta, setProbeMeta } from './db';

export interface BcvContractPayload {
  schema_version: number;
  rate_str: string;
  rate_scaled: number;
  scale: number;
  effective_date: string;
  source: string;
  fetched_at: string;
  is_manual_override: boolean;
}

export interface BcvProbeResult {
  label: string;
  url: string;
  ok: boolean;
  httpStatus: number | null;
  latencyMs: number;
  rateStr?: string;
  rateScaled?: number;
  effectiveDate?: string;
  source?: string;
  error?: string;
}

const META_LAST_BCV_KEY = 'last_bcv_payload';

export function validateBcvContract(raw: unknown): BcvContractPayload {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Payload BCV no es un objeto JSON');
  }
  const obj = raw as Record<string, unknown>;
  if (obj.schema_version !== 1 || obj.scale !== 10000) {
    throw new Error('schema_version o scale no coinciden con el contrato BCV');
  }
  if (typeof obj.rate_str !== 'string' || !/^\d+(\.\d{1,4})?$/.test(obj.rate_str)) {
    throw new Error('rate_str inválido');
  }
  if (typeof obj.rate_scaled !== 'number' || !Number.isSafeInteger(obj.rate_scaled) || obj.rate_scaled <= 0) {
    throw new Error('rate_scaled entero inválido');
  }
  if (typeof obj.effective_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(obj.effective_date)) {
    throw new Error('effective_date inválida');
  }
  return {
    schema_version: obj.schema_version,
    rate_str: obj.rate_str,
    rate_scaled: obj.rate_scaled,
    scale: obj.scale,
    effective_date: obj.effective_date,
    source: typeof obj.source === 'string' ? obj.source : 'unknown',
    fetched_at: typeof obj.fetched_at === 'string' ? obj.fetched_at : '',
    is_manual_override: Boolean(obj.is_manual_override),
  };
}

export async function probeDolarApiDirect(): Promise<BcvProbeResult> {
  const url = 'https://ve.dolarapi.com/v1/dolares/oficial';
  const t0 = performance.now();
  try {
    const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(12000) });
    const latencyMs = Math.round(performance.now() - t0);
    if (!res.ok) {
      return { label: 'DolarAPI directo', url, ok: false, httpStatus: res.status, latencyMs, error: `HTTP ${res.status}` };
    }
    const json = (await res.json()) as Record<string, unknown>;
    const rawRate = json.promedio ?? json.venta ?? json.compra;
    const rawDate = typeof json.fechaActualizacion === 'string' ? json.fechaActualizacion.slice(0, 10) : 'sin fecha';
    return {
      label: 'DolarAPI directo',
      url,
      ok: true,
      httpStatus: res.status,
      latencyMs,
      rateStr: String(rawRate ?? ''),
      effectiveDate: rawDate,
      source: 've.dolarapi.com',
    };
  } catch (err) {
    return {
      label: 'DolarAPI directo',
      url,
      ok: false,
      httpStatus: null,
      latencyMs: Math.round(performance.now() - t0),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function probeBcvJsonEndpoint(label: string, url: string): Promise<BcvProbeResult> {
  const t0 = performance.now();
  try {
    const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(12000) });
    const latencyMs = Math.round(performance.now() - t0);
    if (!res.ok) {
      return { label, url, ok: false, httpStatus: res.status, latencyMs, error: `HTTP ${res.status}` };
    }
    const raw: unknown = await res.json();
    const payload = validateBcvContract(raw);
    await setProbeMeta(META_LAST_BCV_KEY, JSON.stringify(payload));
    return {
      label,
      url,
      ok: true,
      httpStatus: res.status,
      latencyMs,
      rateStr: payload.rate_str,
      rateScaled: payload.rate_scaled,
      effectiveDate: payload.effective_date,
      source: payload.source,
    };
  } catch (err) {
    return {
      label,
      url,
      ok: false,
      httpStatus: null,
      latencyMs: Math.round(performance.now() - t0),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function readCachedBcvPayload(): Promise<BcvContractPayload | null> {
  const raw = await getProbeMeta(META_LAST_BCV_KEY);
  if (!raw) return null;
  try {
    return validateBcvContract(JSON.parse(raw));
  } catch {
    return null;
  }
}
