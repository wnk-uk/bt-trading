import { COST, SLIP_TIERS, type Series } from './strategy.mts';
import { LIQUIDITY_MIN_KRW } from './queries.mts';

// 상대강도 순위 포트폴리오 (2026-11-28 설계 확정).
//   리밸런싱: REBAL_DAYS마다 t일 종가로 순위 → t+1일 시가에 체결.
//   후보: 20일 평균 거래대금 ≥ 하한, L일 수익률 > 0 (절대 모멘텀). L일 수익률 상위 N개 동일비중, 빈 자리는 현금.
//   [국면 필터] BTC 종가 < SMA280이면 전부 현금.
//   비용: 거래한 금액 × (수수료 + 슬리피지 — 후보가 거래대금 10억 이상이라 중간 등급 SLIP_TIERS[1]). 가치 평가는 시가 기준(거래 중단 종목은 마지막 시가 유지).
export const REBAL_DAYS = 7;

export type PortfolioConfig = { lookback: number; topN: number; regime: boolean };
export type EquityPoint = { date: string; equity: number; btc: number; holdings: number };

type Indexed = Series & { at: Map<string, number> };

export function runPortfolio(
  series: Series[],
  btcSeries: Series,
  bull: Map<string, boolean | null>,
  cfg: PortfolioConfig,
  startDate: string,
): EquityPoint[] {
  const idx: Indexed[] = series.map((s) => ({ ...s, at: new Map(s.bars.map((b, i) => [b.date, i] as const)) }));
  const dates = btcSeries.bars.map((b) => b.date).filter((d) => d >= startDate);
  const btcAt = new Map(btcSeries.bars.map((b) => [b.date, b.open] as const));
  const lastOpen = new Map<string, number>();
  const units = new Map<string, number>(); // market → 보유 수량
  let cash = 1;
  let pending: string[] | null = null;
  const out: EquityPoint[] = [];
  const btc0 = btcAt.get(dates[0])!;

  const value = () => {
    let v = cash;
    for (const [m, u] of units) v += u * lastOpen.get(m)!;
    return v;
  };

  for (let k = 0; k < dates.length; k++) {
    const d = dates[k];
    for (const s of idx) {
      const i = s.at.get(d);
      if (i != null) lastOpen.set(s.market, s.bars[i].open);
    }
    // 1) 시가 리밸런싱 (전날 종가 신호)
    if (pending) {
      const total = value();
      const tradable = pending.filter((m) => idx.find((s) => s.market === m)!.at.has(d)); // 오늘 봉 없으면 매수 불가 → 현금
      const target = new Map(tradable.map((m) => [m, total / cfg.topN] as const));
      let turnover = 0;
      const markets = new Set([...units.keys(), ...target.keys()]);
      for (const m of markets) turnover += Math.abs((target.get(m) ?? 0) - (units.get(m) ?? 0) * (lastOpen.get(m) ?? 0));
      const after = total - turnover * (COST.fee + SLIP_TIERS[1].slip);
      units.clear();
      let invested = 0;
      for (const [m] of target) {
        const w = after / cfg.topN;
        units.set(m, w / lastOpen.get(m)!);
        invested += w;
      }
      cash = after - invested;
      pending = null;
    }
    out.push({ date: d, equity: value(), btc: btcAt.get(d)! / btc0, holdings: units.size });

    // 2) 종가 신호 (REBAL_DAYS마다)
    if (k % REBAL_DAYS === 0 && k < dates.length - 1) {
      if (cfg.regime && bull.get(d) === false) {
        pending = [];
      } else {
        const ranked: { m: string; r: number }[] = [];
        for (const s of idx) {
          const i = s.at.get(d);
          if (i == null || i < cfg.lookback) continue;
          const v = s.avgValue20[i];
          if (v == null || v < LIQUIDITY_MIN_KRW) continue;
          const r = s.bars[i].close / s.bars[i - cfg.lookback].close - 1;
          if (r > 0) ranked.push({ m: s.market, r });
        }
        ranked.sort((a, b) => b.r - a.r);
        pending = ranked.slice(0, cfg.topN).map((x) => x.m);
      }
    }
  }
  return out;
}

export type PerfStats = { from: string; to: string; cagr: number; mdd: number; sharpe: number; total: number };

/** 자산 곡선 구간 성과. key로 전략(equity)과 BTC(btc)를 고른다. */
export function perf(points: EquityPoint[], key: 'equity' | 'btc'): PerfStats {
  const v = points.map((p) => p[key]);
  const days = (Date.parse(points[points.length - 1].date) - Date.parse(points[0].date)) / 86_400_000;
  const total = v[v.length - 1] / v[0] - 1;
  let peak = v[0], mdd = 0;
  const rets: number[] = [];
  for (let i = 0; i < v.length; i++) {
    peak = Math.max(peak, v[i]);
    mdd = Math.min(mdd, v[i] / peak - 1);
    if (i > 0) rets.push(v[i] / v[i - 1] - 1);
  }
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const sd = Math.sqrt(rets.reduce((a, r) => a + (r - mean) ** 2, 0) / (rets.length - 1));
  return {
    from: points[0].date,
    to: points[points.length - 1].date,
    cagr: (1 + total) ** (365 / days) - 1,
    mdd,
    sharpe: sd > 0 ? (mean / sd) * Math.sqrt(365) : 0,
    total,
  };
}
