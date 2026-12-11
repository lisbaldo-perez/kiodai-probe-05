import { describe, expect, it } from 'vitest';
import {
  buildAutomaticPayload,
  evaluateManualOverride,
  isWithinDailySanityBounds,
  parseDecimalRateToScaled,
} from '../../../bcv-service/scripts/fetch-bcv.mjs';

describe('Micro-servicio BCV (aritmética entera sin float + sanity checks)', () => {
  it('parsea cadenas decimales con punto y coma sin float', () => {
    expect(parseDecimalRateToScaled('49.1234')).toEqual({ rate_str: '49.1234', rate_scaled: 491234 });
    expect(parseDecimalRateToScaled('49,5')).toEqual({ rate_str: '49.5000', rate_scaled: 495000 });
    expect(parseDecimalRateToScaled('50.12345')).toEqual({ rate_str: '50.1235', rate_scaled: 501235 });
    expect(parseDecimalRateToScaled('50.12344')).toEqual({ rate_str: '50.1234', rate_scaled: 501234 });
  });

  it('rechaza tasas <= 0 o inválidas', () => {
    expect(() => parseDecimalRateToScaled('0')).toThrow();
    expect(() => parseDecimalRateToScaled('-45.10')).toThrow();
    expect(() => parseDecimalRateToScaled('NaN')).toThrow();
  });

  it('rechaza variación diaria mayor a ±25%', () => {
    expect(isWithinDailySanityBounds(600000, 500000)).toBe(true); // +20%
    expect(isWithinDailySanityBounds(625000, 500000)).toBe(true); // +25% exacto
    expect(isWithinDailySanityBounds(625001, 500000)).toBe(false); // > +25%
    expect(isWithinDailySanityBounds(374999, 500000)).toBe(false); // < -25%
  });

  it('aplica manual-override.json solo cuando está activo y no expirado', () => {
    const now = Date.parse('2026-12-11T15:00:00Z');
    const activeOverride = {
      active: true,
      rate_str: '52,8500',
      effective_date: '2026-12-11',
      expires_at: '2026-12-12T23:59:59Z',
    };
    const res = evaluateManualOverride(activeOverride, now);
    expect(res?.is_manual_override).toBe(true);
    expect(res?.rate_scaled).toBe(528500);
    expect(res?.rate_str).toBe('52.8500');

    const expired = { ...activeOverride, expires_at: '2026-12-11T14:00:00Z' };
    expect(evaluateManualOverride(expired, now)).toBeNull();
    expect(evaluateManualOverride({ ...activeOverride, active: false }, now)).toBeNull();
  });

  it('construye contrato oficial y bloquea saltos > 25% desde dolarapi', () => {
    const payload = buildAutomaticPayload(
      { promedio: 49.8765, fechaActualizacion: '2026-12-11T16:00:00Z' },
      490000,
      Date.parse('2026-12-11T17:00:00Z'),
    );
    expect(payload.schema_version).toBe(1);
    expect(payload.rate_scaled).toBe(498765);
    expect(payload.rate_str).toBe('49.8765');
    expect(payload.is_manual_override).toBe(false);

    expect(() =>
      buildAutomaticPayload({ promedio: 99.0, fechaActualizacion: '2026-12-11T16:00:00Z' }, 490000),
    ).toThrow(/±25%/);
  });
});
