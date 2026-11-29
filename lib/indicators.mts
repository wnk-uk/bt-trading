/** Simple moving average; null until `n` values are available. */
export function sma(values: number[], n: number): (number | null)[] {
  const out: (number | null)[] = [];
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= n) sum -= values[i - n];
    out.push(i >= n - 1 ? sum / n : null);
  }
  return out;
}

export type Trend = 'up' | 'sideways' | 'down';

/**
 * 참고용 추세 분류 (미검증 — VALIDATION.md Phase 1에서 검증 예정).
 * 종가 > SMA20 > SMA50 이면 상승, 종가 < SMA20 < SMA50 이면 하락, 나머지 횡보.
 */
export function classifyTrend(close: number, sma20: number | null, sma50: number | null): Trend | null {
  if (sma20 == null || sma50 == null) return null;
  if (close > sma20 && sma20 > sma50) return 'up';
  if (close < sma20 && sma20 < sma50) return 'down';
  return 'sideways';
}
