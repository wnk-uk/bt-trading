import { openDb, getBars, type Bar } from './db.mts';
import { sma, classifyTrend, type Trend } from './indicators.mts';

// VALIDATION.md 초안 수치 (★). 확정되면 여기만 바꾼다.
export const LIQUIDITY_MIN_KRW = 1_000_000_000; // 직전 20일 평균 거래대금 하한
export const REGIME_MA_DAYS = 280; // BTC 국면 이동평균 (stock-scope 40주 ≈ 280일, 미검증)
const BTC = 'KRW-BTC';

export type MarketMeta = { market: string; korean_name: string; english_name: string; warning: boolean };

export type Regime = { date: string; close: number; ma: number; bull: boolean } | null;

function btcRegime(btc: Bar[]): Regime {
  const ma = sma(btc.map((b) => b.close), REGIME_MA_DAYS);
  const i = btc.length - 1;
  if (i < 0 || ma[i] == null) return null;
  return { date: btc[i].date, close: btc[i].close, ma: ma[i]!, bull: btc[i].close >= ma[i]! };
}

export type ScreenerRow = MarketMeta & {
  close: number;
  r1: number | null;
  r7: number | null;
  r30: number | null;
  avgValue20: number;
  liquid: boolean;
  trend: Trend | null;
  bars: number;
};

export type Screener = { asOf: string; regime: Regime; rows: ScreenerRow[] };

const ret = (closes: number[], days: number) => {
  const i = closes.length - 1;
  return i - days >= 0 ? closes[i] / closes[i - days] - 1 : null;
};

/** 현재 상장된 전 종목의 최근 지표. 화면의 "추세"는 참고용(미검증). */
export function getScreener(): Screener {
  const db = openDb();
  try {
    const meta = db
      .prepare('SELECT market, korean_name, english_name, warning FROM markets WHERE delisted_at IS NULL')
      .all() as (Omit<MarketMeta, 'warning'> & { warning: number })[];
    const asOf = (db.prepare('SELECT MAX(date) AS d FROM candles').get() as { d: string }).d;
    // SMA50·30일 수익률에 충분한 최근 구간만 읽는다.
    const from = new Date(Date.parse(asOf) - 80 * 86_400_000).toISOString().slice(0, 10);
    const recent = db
      .prepare('SELECT market, date, close, value FROM candles WHERE date >= ? ORDER BY market, date')
      .all(from) as { market: string; date: string; close: number; value: number }[];
    const byMarket = new Map<string, { close: number; value: number; date: string }[]>();
    for (const r of recent) (byMarket.get(r.market) ?? byMarket.set(r.market, []).get(r.market)!).push(r);
    const counts = new Map(
      (db.prepare('SELECT market, COUNT(*) AS n FROM candles GROUP BY market').all() as { market: string; n: number }[]).map(
        (r) => [r.market, r.n],
      ),
    );
    const regime = btcRegime(getBars(db, BTC));

    const rows: ScreenerRow[] = [];
    for (const m of meta) {
      const bars = byMarket.get(m.market);
      if (!bars?.length || bars[bars.length - 1].date !== asOf) continue; // 최신 봉 없는 종목(거래중단 등) 제외
      const closes = bars.map((b) => b.close);
      const last20 = bars.slice(-20);
      const avgValue20 = last20.reduce((s, b) => s + b.value, 0) / last20.length;
      const i = closes.length - 1;
      rows.push({
        ...m,
        warning: !!m.warning,
        close: closes[i],
        r1: ret(closes, 1),
        r7: ret(closes, 7),
        r30: ret(closes, 30),
        avgValue20,
        liquid: last20.length === 20 && avgValue20 >= LIQUIDITY_MIN_KRW,
        trend: classifyTrend(closes[i], sma(closes, 20)[i], sma(closes, 50)[i]),
        bars: counts.get(m.market) ?? bars.length,
      });
    }
    return { asOf, regime, rows };
  } finally {
    db.close();
  }
}

export type CoinDetail = MarketMeta & {
  bars: Bar[];
  sma20: (number | null)[];
  sma50: (number | null)[];
  trend: Trend | null;
  high365: number;
  low365: number;
  ath: { price: number; date: string };
  avgValue20: number;
  liquid: boolean;
  delisted_at: string | null;
  regime: Regime;
};

export function getCoinDetail(market: string): CoinDetail | null {
  const db = openDb();
  try {
    const meta = db
      .prepare('SELECT market, korean_name, english_name, warning, delisted_at FROM markets WHERE market = ?')
      .get(market) as (Omit<MarketMeta, 'warning'> & { warning: number; delisted_at: string | null }) | undefined;
    const bars = getBars(db, market);
    if (!meta || bars.length === 0) return null;
    const closes = bars.map((b) => b.close);
    const s20 = sma(closes, 20);
    const s50 = sma(closes, 50);
    const i = bars.length - 1;
    const y = bars.slice(-365);
    const athBar = bars.reduce((a, b) => (b.high > a.high ? b : a));
    const last20 = bars.slice(-20);
    const avgValue20 = last20.reduce((s, b) => s + b.value, 0) / last20.length;
    return {
      ...meta,
      warning: !!meta.warning,
      bars,
      sma20: s20,
      sma50: s50,
      trend: classifyTrend(closes[i], s20[i], s50[i]),
      high365: Math.max(...y.map((b) => b.high)),
      low365: Math.min(...y.map((b) => b.low)),
      ath: { price: athBar.high, date: athBar.date },
      avgValue20,
      liquid: last20.length === 20 && avgValue20 >= LIQUIDITY_MIN_KRW,
      regime: btcRegime(getBars(db, BTC)),
    };
  } finally {
    db.close();
  }
}
