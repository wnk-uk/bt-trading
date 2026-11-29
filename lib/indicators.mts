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

/** 지수이동평균. 처음 n개의 단순평균으로 시작, 그 전은 null. */
export function ema(values: number[], n: number): (number | null)[] {
  const out: (number | null)[] = [];
  const k = 2 / (n + 1);
  let prev: number | null = null, sum = 0;
  for (let i = 0; i < values.length; i++) {
    if (prev == null) {
      sum += values[i];
      if (i === n - 1) prev = sum / n;
      out.push(prev);
    } else {
      prev = values[i] * k + prev * (1 - k);
      out.push(prev);
    }
  }
  return out;
}

/** 이동표준편차 (모집단). null until `n` values. */
export function rollingStd(values: number[], n: number): (number | null)[] {
  const m = sma(values, n);
  return values.map((_, i) => {
    if (m[i] == null) return null;
    let s = 0;
    for (let j = i - n + 1; j <= i; j++) s += (values[j] - m[i]!) ** 2;
    return Math.sqrt(s / n);
  });
}

/** 오르내림이 모두 0(가격 변동 없음)이면 중립 50 — 100(과매수)으로 읽히지 않게. */
const rsiOf = (g: number, l: number) => (l === 0 ? (g === 0 ? 50 : 100) : 100 - 100 / (1 + g / l));

/** RSI (Wilder). 처음 n개 변화의 평균으로 시작. */
export function rsi(closes: number[], n = 14): (number | null)[] {
  const out: (number | null)[] = [null];
  let g = 0, l = 0;
  for (let i = 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    const up = Math.max(d, 0), dn = Math.max(-d, 0);
    if (i <= n) {
      g += up / n; l += dn / n;
      out.push(i === n ? rsiOf(g, l) : null);
    } else {
      g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n;
      out.push(rsiOf(g, l));
    }
  }
  return out;
}

const hhOf = (a: number[], i: number, n: number) => { let m = -Infinity; for (let j = i - n + 1; j <= i; j++) m = Math.max(m, a[j]); return m; };
const llOf = (a: number[], i: number, n: number) => { let m = Infinity; for (let j = i - n + 1; j <= i; j++) m = Math.min(m, a[j]); return m; };

/** 슬로우 스토캐스틱 (n, 3, 3): K = 3일 평균 %K, D = K의 3일 평균. */
export function stochastic(h: number[], l: number[], c: number[], n = 14): { k: (number | null)[]; d: (number | null)[] } {
  const raw = c.map((_, i) => {
    if (i < n - 1) return null;
    const hh = hhOf(h, i, n), ll = llOf(l, i, n);
    return hh > ll ? ((c[i] - ll) / (hh - ll)) * 100 : 50;
  });
  const avg3 = (a: (number | null)[]) => a.map((_, i) => (i >= 2 && a[i] != null && a[i - 1] != null && a[i - 2] != null ? (a[i]! + a[i - 1]! + a[i - 2]!) / 3 : null));
  const k = avg3(raw);
  return { k, d: avg3(k) };
}

/** 일목균형표. 선행스팬 A·B는 26봉 앞으로 그리므로, t일에 보이는 값 = t−26일에 계산한 값 (미래 데이터 없음). */
export function ichimoku(h: number[], l: number[]): { tenkan: (number | null)[]; kijun: (number | null)[]; spanA: (number | null)[]; spanB: (number | null)[] } {
  const mid = (i: number, n: number) => (i >= n - 1 ? (hhOf(h, i, n) + llOf(l, i, n)) / 2 : null);
  const tenkan = h.map((_, i) => mid(i, 9));
  const kijun = h.map((_, i) => mid(i, 26));
  const spanA = h.map((_, i) => (i >= 26 && tenkan[i - 26] != null && kijun[i - 26] != null ? (tenkan[i - 26]! + kijun[i - 26]!) / 2 : null));
  const spanB = h.map((_, i) => (i >= 26 ? mid(i - 26, 52) : null));
  return { tenkan, kijun, spanA, spanB };
}

/** ADX / +DI / −DI (Wilder, n=14). */
export function adx(h: number[], l: number[], c: number[], n = 14): { adx: (number | null)[]; pdi: (number | null)[]; mdi: (number | null)[] } {
  const len = c.length;
  const out = { adx: Array<number | null>(len).fill(null), pdi: Array<number | null>(len).fill(null), mdi: Array<number | null>(len).fill(null) };
  let tr = 0, pdm = 0, mdm = 0, adxv = 0;
  const dx: number[] = [];
  for (let i = 1; i < len; i++) {
    const t = Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1]));
    const up = h[i] - h[i - 1], dn = l[i - 1] - l[i];
    const p = up > dn && up > 0 ? up : 0, m = dn > up && dn > 0 ? dn : 0;
    if (i <= n) { tr += t; pdm += p; mdm += m; } else { tr = tr - tr / n + t; pdm = pdm - pdm / n + p; mdm = mdm - mdm / n + m; }
    if (i < n) continue;
    const pdi = tr > 0 ? (100 * pdm) / tr : 0, mdi = tr > 0 ? (100 * mdm) / tr : 0;
    out.pdi[i] = pdi; out.mdi[i] = mdi;
    const d = pdi + mdi > 0 ? (100 * Math.abs(pdi - mdi)) / (pdi + mdi) : 0;
    dx.push(d);
    if (dx.length === n) { adxv = dx.reduce((a, b) => a + b, 0) / n; out.adx[i] = adxv; }
    else if (dx.length > n) { adxv = (adxv * (n - 1) + d) / n; out.adx[i] = adxv; }
  }
  return out;
}

/** OBV (거래대금 기준): 오른 날은 더하고 내린 날은 뺀 누적 거래대금. */
export function obv(c: number[], v: number[]): number[] {
  const out: number[] = [0];
  for (let i = 1; i < c.length; i++) out.push(out[i - 1] + (c[i] > c[i - 1] ? v[i] : c[i] < c[i - 1] ? -v[i] : 0));
  return out;
}
