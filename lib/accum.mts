import { buyFill, sellFill, netReturn, slipFor, type Series, type Trade } from './strategy.mts';

// 매집 패턴 전략 (2026-11-28 사용자 가설): 가격 횡보 중 거래량 폭발 → 진입, 진입 후 고점 대비 하락 시 청산.
// "매집량"은 일봉만으로는 직접 알 수 없어, 횡보 구간의 초과 거래량(평소 중앙값 대비)으로 근사한다.
// 모든 판단은 i번째 봉까지만 사용 (scripts/test-accum.mts로 확인).
export const ACCUM_FIXED = {
  flatWindow: 20, // 횡보 판단 기간
  baseWindow: 60, // 평소 거래량(중앙값) 기간 — 당일 제외
  maxDayMove: 0.1, // 신호일 등락 ±10% 이내
  minAvgValue: 500_000_000, // 직전 20일 평균 거래대금 5억 원 이상 (2026-11-28 1억→5억: 1~5억 구간은 호가가 얇아 체결 가정을 믿기 어려움)
};

export type AccumParams = { volMult: number; flatRange: number; trail: number };
export type AccumTrade = Trade & { excess: number }; // excess = 횡보 구간 초과 거래량 합 (평소 하루치 거래량 단위)

const median = (a: number[]) => {
  const s = [...a].sort((x, y) => x - y);
  const n = s.length;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
};

/** i번째 봉의 매집 판단 재료 (거래 상세 화면의 "진입 이유"도 이 값을 그대로 보여준다). 이력 부족이면 null. */
export function accumMetrics(s: Series, i: number) {
  const { flatWindow: W, baseWindow: B } = ACCUM_FIXED;
  const { bars } = s;
  if (i < B + W) return null;
  const base = median(bars.slice(i - B, i).map((b) => b.volume)); // 직전 60일 거래량 중앙값 (당일 제외)
  const closes = bars.slice(i - W + 1, i + 1).map((b) => b.close);
  const lo = Math.min(...closes), hi = Math.max(...closes);
  let excess = 0;
  if (base > 0) for (let j = i - W + 1; j <= i; j++) excess += Math.max(0, bars[j].volume - base) / base;
  return {
    avgValue: s.avgValue20[i - 1], // 직전 20일 평균 거래대금
    base,
    volume: bars[i].volume,
    dayMove: bars[i].close / bars[i - 1].close - 1,
    range: (hi - lo) / lo, // 20일 종가 폭
    excess,
  };
}

/** i번째 봉 종가 기준 진입 신호. 신호면 매집량 근사치를, 아니면 null. */
export function accumSignal(s: Series, i: number, p: AccumParams): number | null {
  const m = accumMetrics(s, i);
  if (!m) return null;
  if (m.avgValue == null || m.avgValue < ACCUM_FIXED.minAvgValue) return null;
  if (!(m.base > 0) || m.volume < p.volMult * m.base) return null;
  if (Math.abs(m.dayMove) > ACCUM_FIXED.maxDayMove) return null;
  if (m.range > p.flatRange) return null;
  return m.excess;
}

// 매집 후 돌파 (2026-11-28): 매집 셋업 후 BREAKOUT_WAIT일 안에 종가가 박스 최고가(셋업일까지 20일 고가)를 넘으면 진입.
// 그 전에 종가가 박스 최저가 아래로 내려가면 셋업 취소. 새 셋업이 생기면 박스 갱신. 청산은 simulateAccum과 같음.
export const BREAKOUT_WAIT = 20;

export function simulateBreakout(s: Series, btcOpen: Map<string, number>, btcLast: number, p: AccumParams): AccumTrade[] {
  const { bars } = s;
  const W = ACCUM_FIXED.flatWindow;
  const out: AccumTrade[] = [];
  let setup: { idx: number; top: number; low: number; excess: number } | null = null;
  let pos: { signalDate: string; entryIdx: number; peak: number; excess: number; slip: number } | null = null;
  const push = (exitIdx: number, exitPrice: number, open: boolean, btcExit: number | undefined) => {
    const e = bars[pos!.entryIdx];
    const adv = s.avgValue20[pos!.entryIdx - 1];
    const entryPrice = buyFill(e.open, slipFor(adv));
    const b0 = btcOpen.get(e.date);
    out.push({
      market: s.market,
      signalDate: pos!.signalDate,
      entryDate: e.date,
      entryPrice,
      exitDate: bars[exitIdx].date,
      exitPrice,
      ret: netReturn(entryPrice, exitPrice),
      btcRet: b0 != null && btcExit != null ? btcExit / b0 - 1 : null,
      days: (Date.parse(bars[exitIdx].date) - Date.parse(e.date)) / 86_400_000,
      open,
      excess: pos!.excess,
      adv,
      slip: slipFor(adv),
    });
  };
  for (let i = 0; i < bars.length - 1; i++) {
    if (pos) {
      if (i < pos.entryIdx) continue;
      pos.peak = Math.max(pos.peak, bars[i].close);
      if (bars[i].close <= pos.peak * (1 - p.trail)) {
        const x = bars[i + 1];
        push(i + 1, sellFill(x.open, pos.slip), false, btcOpen.get(x.date));
        pos = null;
      }
      continue;
    }
    const ex = accumSignal(s, i, p);
    if (ex != null) {
      const box = bars.slice(i - W + 1, i + 1);
      setup = { idx: i, top: Math.max(...box.map((b) => b.high)), low: Math.min(...box.map((b) => b.low)), excess: ex };
      continue;
    }
    if (!setup) continue;
    if (i - setup.idx > BREAKOUT_WAIT || bars[i].close < setup.low) {
      setup = null;
    } else if (bars[i].close > setup.top) {
      pos = { signalDate: bars[i].date, entryIdx: i + 1, peak: bars[i + 1].open, excess: setup.excess, slip: slipFor(s.avgValue20[i]) };
      setup = null;
    }
  }
  if (pos && pos.entryIdx < bars.length) push(bars.length - 1, sellFill(bars[bars.length - 1].close, pos.slip), true, btcLast); // 보유 중: 매도 비용 포함
  return out;
}

/** 종목당 동시 1포지션. 진입 = 신호 다음 봉 시가, 청산 = 종가가 보유 중 최고 종가 × (1 − trail) 이하 → 다음 봉 시가. */
export function simulateAccum(s: Series, btcOpen: Map<string, number>, btcLast: number, p: AccumParams): AccumTrade[] {
  const { bars } = s;
  const out: AccumTrade[] = [];
  let pos: { signalDate: string; entryIdx: number; peak: number; excess: number; slip: number } | null = null;
  const push = (exitIdxOrLast: number, exitPrice: number, open: boolean, btcExit: number | undefined) => {
    const e = bars[pos!.entryIdx];
    const adv = s.avgValue20[pos!.entryIdx - 1];
    const entryPrice = buyFill(e.open, slipFor(adv));
    const b0 = btcOpen.get(e.date);
    const exitDate = bars[exitIdxOrLast].date;
    out.push({
      market: s.market,
      signalDate: pos!.signalDate,
      entryDate: e.date,
      entryPrice,
      exitDate,
      exitPrice,
      ret: netReturn(entryPrice, exitPrice),
      btcRet: b0 != null && btcExit != null ? btcExit / b0 - 1 : null,
      days: (Date.parse(exitDate) - Date.parse(e.date)) / 86_400_000,
      open,
      excess: pos!.excess,
      adv,
      slip: slipFor(adv),
    });
  };
  for (let i = 0; i < bars.length - 1; i++) {
    if (!pos) {
      const ex = accumSignal(s, i, p);
      if (ex != null) pos = { signalDate: bars[i].date, entryIdx: i + 1, peak: bars[i + 1].open, excess: ex, slip: slipFor(s.avgValue20[i]) };
      continue;
    }
    if (i < pos.entryIdx) continue;
    pos.peak = Math.max(pos.peak, bars[i].close);
    if (bars[i].close <= pos.peak * (1 - p.trail)) {
      const x = bars[i + 1];
      push(i + 1, sellFill(x.open, pos.slip), false, btcOpen.get(x.date));
      pos = null;
    }
  }
  if (pos && pos.entryIdx < bars.length) {
    const last = bars.length - 1;
    push(last, sellFill(bars[last].close, pos.slip), true, btcLast); // 보유 중: 지금 판다고 가정 (매도 비용 포함)
  }
  return out;
}
