declare module '*fetch-bcv.mjs' {
  export function parseDecimalRateToScaled(rawInput: string | number): {
    rate_str: string;
    rate_scaled: number;
  };
  export function isWithinDailySanityBounds(
    newRateScaled: number,
    previousRateScaled: number | null,
  ): boolean;
  export function evaluateManualOverride(
    overrideObj: Record<string, unknown>,
    nowMs?: number,
  ): {
    schema_version: number;
    rate_str: string;
    rate_scaled: number;
    scale: number;
    effective_date: string;
    source: string;
    fetched_at: string;
    is_manual_override: boolean;
  } | null;
  export function buildAutomaticPayload(
    apiJson: Record<string, unknown>,
    previousRateScaled: number | null,
    nowMs?: number,
  ): {
    schema_version: number;
    rate_str: string;
    rate_scaled: number;
    scale: number;
    effective_date: string;
    source: string;
    fetched_at: string;
    is_manual_override: boolean;
  };
}
