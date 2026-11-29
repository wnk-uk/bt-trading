import { openDb, getBars, type Bar } from './db.mts';
import { prepare, simulate, summarize, btcBullByDate, VARIANTS, VARIANT_PARAMS, type Stats, type Trade, type Variant } from './strategy.mts';

export type SimResult = {
  asOf: string;
  from: string;
  markets: number;
  variants: Record<Variant, { trades: Trade[]; stats: Stats | null; byYear: { year: string; stats: Stats | null }[] }>;
};

/** 전 종목 데이터 + BTC 국면/시가 맵을 한 번에 로드 (sim·tune 공용). */
export function loadUniverse() {
  const db = openDb();
  let all: { market: string; bars: Bar[] }[];
  try {
    const markets = (db.prepare('SELECT DISTINCT market FROM candles ORDER BY market').all() as { market: string }[]).map((r) => r.market);
    all = markets.map((m) => ({ market: m, bars: getBars(db, m) }));
  } finally {
    db.close();
  }
  const btc = all.find((x) => x.market === 'KRW-BTC')!.bars;
  const bull = btcBullByDate(btc);
  const btcOpen = new Map(btc.map((b) => [b.date, b.open] as const));
  const btcLast = btc[btc.length - 1].close;
  const series = all.map((x) => prepare(x.market, x.bars));
  return { series, bull, btcOpen, btcLast, asOf: btc[btc.length - 1].date, from: btc[0].date };
}

/** 과거 가상매매: 현재 DB의 모든 종목(생존종목 기준)을 같은 규칙으로 재생. 투자유의 이력은 없어 미적용. */
export function runSim(): SimResult {
  const { series, bull, btcOpen, btcLast, asOf, from } = loadUniverse();
  const variants = {} as SimResult['variants'];
  for (const v of VARIANTS) {
    const trades = series.flatMap((s) => simulate(s, bull, btcOpen, btcLast, v, VARIANT_PARAMS[v]));
    const years = [...new Set(trades.map((t) => t.entryDate.slice(0, 4)))].sort();
    variants[v] = {
      trades,
      stats: summarize(trades),
      byYear: years.map((year) => ({ year, stats: summarize(trades.filter((t) => t.entryDate.startsWith(year))) })),
    };
  }
  return { asOf, from, markets: series.length, variants };
}
