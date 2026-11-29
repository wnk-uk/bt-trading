import type { Bar } from './db.mts';
import { sma } from './indicators.mts';
import { LIQUIDITY_MIN_KRW, REGIME_MA_DAYS } from './queries.mts';

// 가상매매 규칙 — 과거(sim)와 실시간(paper)이 이 파일 하나를 공유한다.
// 모든 지표 배열은 인과적(i번째 값은 i번째 봉까지만 사용) → 미래 데이터 누출 없음 (scripts/test-strategy.mts로 확인).
//   진입 신호(t일 종가): 종가 > SMA20 > SMA50, 20일 평균 거래대금 ≥ 하한, [국면 필터] BTC 종가 ≥ SMA280
//   청산 신호(t일 종가): 종가 < SMA20
//   체결: 신호 다음 봉 시가 ± 슬리피지, 수수료 양방향
export const COST = { fee: 0.0005 }; // 편도
// 슬리피지(편도)는 종목 유동성(신호일 20일 평균 거래대금)별. 2026-11-28 업비트 KRW 302종목 호가창 실측:
//   100만 원 시장가 매수 체결 비용 중앙값 — 200억 이상 0.04% · 5~200억 0.22~0.25% (상위 25% 0.35~0.37%) · 5억 미만 0.28% (상위 25% 0.42%)
//   → 보수적으로 중앙값과 상위 25% 사이로 잡음. 매수·매도 같은 값 (포지션의 신호일 기준으로 고정).
export const SLIP_TIERS: { minAdv: number; slip: number; label: string }[] = [
  { minAdv: 20_000_000_000, slip: 0.001, label: '거래대금 200억 이상' },
  { minAdv: 500_000_000, slip: 0.003, label: '5억~200억' },
  { minAdv: 0, slip: 0.005, label: '5억 미만' },
];
export const slipFor = (adv: number | null | undefined) => SLIP_TIERS.find((t) => (adv ?? 0) >= t.minAdv)!.slip;
// 'ext10' = 국면 필터 켬 + 진입 시 SMA20 대비 10% 이상 (2026-11-28 tune 관찰 → 실시간으로만 검증하는 가설)
export type Variant = 'regime' | 'noregime' | 'ext10';
export const VARIANTS: Variant[] = ['regime', 'noregime', 'ext10'];
export const VARIANT_LABEL: Record<Variant, string> = { regime: '20일선 추세 · BTC 280일선 위만', noregime: '20일선 추세 · BTC 무관', ext10: '20일선 추세 · 20일선보다 10%↑만 (가설)' };

export type Series = {
  market: string;
  bars: Bar[];
  sma20: (number | null)[];
  sma50: (number | null)[];
  avgValue20: (number | null)[];
};

export function prepare(market: string, bars: Bar[]): Series {
  const closes = bars.map((b) => b.close);
  return { market, bars, sma20: sma(closes, 20), sma50: sma(closes, 50), avgValue20: sma(bars.map((b) => b.value), 20) };
}

/** date → BTC가 SMA280 이상인지 (이력 부족 구간은 null = 필터하지 않음, stock-scope와 동일). */
export function btcBullByDate(btc: Bar[]): Map<string, boolean | null> {
  const ma = sma(btc.map((b) => b.close), REGIME_MA_DAYS);
  return new Map(btc.map((b, i) => [b.date, ma[i] == null ? null : b.close >= ma[i]!] as const));
}

/** 규칙 파라미터. BASE_PARAMS = 현재 규칙 (실시간 가상매매가 사용). 다른 값은 scripts/tune.mts 검증용. */
export type Params = {
  minExt: number; // 진입: 종가 ≥ SMA20 × (1 + minExt)
  exitBuffer: number; // 청산: 종가 < SMA20 × (1 − exitBuffer)
  exitConfirm: number; // 청산: 위 조건이 N일 연속
};
export const BASE_PARAMS: Params = { minExt: 0, exitBuffer: 0, exitConfirm: 1 };
/** 변형별 규칙 파라미터 — 과거(sim)와 실시간(paper)이 같이 쓴다. 국면 필터 여부는 entrySignal의 variant로 결정. */
export const VARIANT_PARAMS: Record<Variant, Params> = {
  regime: BASE_PARAMS,
  noregime: BASE_PARAMS,
  ext10: { ...BASE_PARAMS, minExt: 0.1 },
};

export function entrySignal(s: Series, i: number, bull: boolean | null | undefined, variant: Variant, p: Params = BASE_PARAMS): boolean {
  const c = s.bars[i].close, a = s.sma20[i], b = s.sma50[i], v = s.avgValue20[i];
  if (a == null || b == null || v == null) return false;
  if (!(c > a && a > b)) return false;
  if (c < a * (1 + p.minExt)) return false;
  if (v < LIQUIDITY_MIN_KRW) return false;
  return variant === 'noregime' || bull !== false;
}

export function exitSignal(s: Series, i: number, p: Params = BASE_PARAMS): boolean {
  for (let k = 0; k < p.exitConfirm; k++) {
    const a = s.sma20[i - k];
    if (i - k < 0 || a == null || !(s.bars[i - k].close < a * (1 - p.exitBuffer))) return false;
  }
  return true;
}

export const buyFill = (open: number, slip: number) => open * (1 + slip);
export const sellFill = (px: number, slip: number) => px * (1 - slip);
/** 수수료 차감 후 순수익률. buy·sell은 슬리피지 반영 체결가. */
export const netReturn = (buy: number, sell: number) => (sell * (1 - COST.fee)) / (buy * (1 + COST.fee)) - 1;
/** 비용 전 수익률 (시가 그대로 사고팔았다면). 체결가에서 슬리피지를 되돌려 계산. */
export const grossReturn = (buy: number, sell: number, slip: number) => sell / (1 - slip) / (buy / (1 + slip)) - 1;

export type Trade = {
  market: string;
  signalDate: string;
  entryDate: string;
  entryPrice: number;
  exitDate: string; // open 포지션이면 마지막 봉 날짜
  exitPrice: number; // 슬리피지 반영 체결가. open 포지션이면 마지막 종가로 지금 판다고 가정
  ret: number; // 수수료·슬리피지 차감 순수익률 (open 포지션 포함)
  btcRet: number | null; // 같은 보유 구간 BTC 수익률 (비교 기준, 비용 없음)
  days: number;
  open: boolean;
  adv: number | null; // 신호일 20일 평균 거래대금 (슬리피지·투입액 결정)
  slip: number; // 적용한 편도 슬리피지
};

const DAY = 86_400_000;

/** 한 종목에 대해 과거 가상매매. 종목당 동시 1포지션. */
export function simulate(
  s: Series,
  bull: Map<string, boolean | null>,
  btcOpen: Map<string, number>,
  btcLast: number,
  variant: Variant,
  p: Params = BASE_PARAMS,
): Trade[] {
  const trades: Trade[] = [];
  const { bars } = s;
  let pos: { signalDate: string; entryIdx: number; slip: number } | null = null;
  const close = (exitDate: string, exitPrice: number, entryIdx: number, signalDate: string, open: boolean, btcExit: number | undefined) => {
    const e = bars[entryIdx];
    const adv = s.avgValue20[entryIdx - 1];
    const entryPrice = buyFill(e.open, slipFor(adv));
    const b0 = btcOpen.get(e.date);
    trades.push({
      market: s.market,
      signalDate,
      entryDate: e.date,
      entryPrice,
      exitDate,
      exitPrice,
      ret: netReturn(entryPrice, exitPrice),
      btcRet: b0 != null && btcExit != null ? btcExit / b0 - 1 : null,
      days: (Date.parse(exitDate) - Date.parse(e.date)) / DAY,
      open,
      adv,
      slip: slipFor(adv),
    });
  };
  for (let i = 0; i < bars.length - 1; i++) {
    if (!pos) {
      if (entrySignal(s, i, bull.get(bars[i].date), variant, p)) pos = { signalDate: bars[i].date, entryIdx: i + 1, slip: slipFor(s.avgValue20[i]) };
    } else if (i >= pos.entryIdx && exitSignal(s, i, p)) {
      const x = bars[i + 1];
      close(x.date, sellFill(x.open, pos.slip), pos.entryIdx, pos.signalDate, false, btcOpen.get(x.date));
      pos = null;
    }
  }
  if (pos && pos.entryIdx < bars.length) {
    const last = bars[bars.length - 1];
    close(last.date, sellFill(last.close, pos.slip), pos.entryIdx, pos.signalDate, true, btcLast); // 보유 중: 지금 판다고 가정 (매도 비용 포함)
  }
  return trades;
}

export type Stats = {
  n: number;
  winRate: number;
  avgWin: number;
  avgLoss: number;
  payoff: number; // 평균 이익 / |평균 손실|
  expectancy: number; // 거래당 평균 순수익률
  expectancyTrim: number; // 상위 1% 거래 제외 평균 (소수 대박 거래 의존도 확인)
  median: number;
  t: number; // 평균 수익률 t값 (거래 기간이 겹치므로 과대평가 가능)
  avgDays: number;
  excessVsBtc: number | null; // 거래당 (순수익 − 같은 기간 BTC 수익) 평균
  beatBtc: number | null; // BTC보다 나은 거래 비율
};

export function summarize(trades: Trade[]): Stats | null {
  const t = trades.filter((x) => !x.open);
  const n = t.length;
  if (n === 0) return null;
  const rets = t.map((x) => x.ret);
  const wins = rets.filter((r) => r > 0), losses = rets.filter((r) => r <= 0);
  const mean = rets.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(rets.reduce((a, r) => a + (r - mean) ** 2, 0) / Math.max(1, n - 1));
  const avg = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  const withBtc = t.filter((x) => x.btcRet != null);
  const sorted = [...rets].sort((a, b) => a - b);
  return {
    n,
    winRate: wins.length / n,
    avgWin: avg(wins),
    avgLoss: avg(losses),
    payoff: losses.length && avg(losses) !== 0 ? avg(wins) / Math.abs(avg(losses)) : Infinity,
    expectancy: mean,
    expectancyTrim: avg(sorted.slice(0, n - Math.floor(n * 0.01))),
    median: n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2,
    t: sd > 0 ? mean / (sd / Math.sqrt(n)) : 0,
    avgDays: avg(t.map((x) => x.days)),
    excessVsBtc: withBtc.length ? avg(withBtc.map((x) => x.ret - x.btcRet!)) : null,
    beatBtc: withBtc.length ? withBtc.filter((x) => x.ret > x.btcRet!).length / withBtc.length : null,
  };
}
