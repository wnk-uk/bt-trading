import { openDb, getBars } from './db.mts';
import { getBars1h, ensure1h } from './candles1h.mts';
import { btcBullByDate, type Series } from './strategy.mts';

// 가상 투자자 리그용 전 종목 1시간봉 (2026-11-30). 지표·신호는 일봉과 같은 코드를 봉 단위로 그대로 쓴다 (20일선 → 20시간선).
//   거래대금 기준(유동성 하한·슬리피지)은 일봉과 같은 원 단위가 되도록 "최근 24시간 거래대금 합"을 쓴다.
//   BTC 280일선 조건은 일봉 기준 그대로 — 그 시각에 이미 끝난 전날 일봉으로 판정 (미래 데이터 안 씀).

const sma = (a: number[], n: number) => {
  const out: (number | null)[] = new Array(a.length).fill(null);
  let s = 0;
  for (let i = 0; i < a.length; i++) { s += a[i]; if (i >= n) s -= a[i - n]; if (i >= n - 1) out[i] = s / n; }
  return out;
};

export function prepare1h(market: string, bars: Series['bars']): Series {
  const c = bars.map((b) => b.close), v = bars.map((b) => b.value);
  const day = sma(v, 24).map((x) => (x == null ? null : x * 24));
  return { market, bars, sma20: sma(c, 20), sma50: sma(c, 50), avgValue20: day };
}

export type Universe1h = { series: Series[]; bull: Map<string, boolean | null>; btcOpen: Map<string, number>; btcLast: number; asOf: string; version: string };
let cache: Universe1h | null = null;

export function loadUniverse1h(): Universe1h {
  const db = openDb();
  try {
    ensure1h(db);
    const version = (db.prepare("SELECT value FROM paper_meta WHERE key = 'data_version_1h'").get() as { value: string } | undefined)?.value
      ?? `rowid:${(db.prepare('SELECT MAX(rowid) AS v FROM candles_1h').get() as { v: number | null }).v}`;
    if (cache?.version === version) return cache;
    const markets = (db.prepare('SELECT DISTINCT market FROM candles_1h ORDER BY market').all() as { market: string }[]).map((r) => r.market);
    const series = markets.map((m) => prepare1h(m, getBars1h(db, m)));
    const btcDaily = btcBullByDate(getBars(db, 'KRW-BTC'));
    const dailyDates = [...btcDaily.keys()].sort();
    const btc = series.find((s) => s.market === 'KRW-BTC');
    // 그 날보다 앞선 마지막 일봉의 판정 (날짜별로 한 번만 계산)
    const byDay = new Map<string, boolean | null>();
    const prevBull = (d: string) => {
      if (byDay.has(d)) return byDay.get(d)!;
      let lo = 0, hi = dailyDates.length - 1, at = -1;
      while (lo <= hi) { const m = (lo + hi) >> 1; if (dailyDates[m] < d) { at = m; lo = m + 1; } else hi = m - 1; }
      const v = at >= 0 ? btcDaily.get(dailyDates[at]) ?? null : null;
      byDay.set(d, v);
      return v;
    };
    const bull = new Map<string, boolean | null>();
    for (const s of series) for (const b of s.bars) if (!bull.has(b.date)) bull.set(b.date, prevBull(b.date.slice(0, 10)));
    const btcOpen = new Map((btc?.bars ?? []).map((b) => [b.date, b.open] as const));
    const asOf = btc?.bars.at(-1)?.date ?? '';
    cache = { series, bull, btcOpen, btcLast: btc?.bars.at(-1)?.close ?? 0, asOf, version };
    return cache;
  } finally {
    db.close();
  }
}
