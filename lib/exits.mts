import { buyFill, sellFill, netReturn, slipFor, entrySignal, VARIANT_PARAMS, type Series, type Trade } from './strategy.mts';
import type { Bar } from './db.mts';
import { accumSignal, ACCUM_FIXED, BREAKOUT_WAIT, type AccumParams } from './accum.mts';

// 승률 개선 2차 (2026-11-28): 진입 신호와 청산 방식을 분리해 조합 실험.
// 익절·손절은 장중(고가·저가) 체결 = 실시간 감시(업비트 웹소켓)로 실제 가능한 방식에 맞춤.
//   시가가 이미 손절가 아래면 시가 손절, 익절가 위면 시가 익절(갭 — 장 시작 순간 체결, 2026-11-29).
//   그 외 같은 날 익절·손절 모두 닿으면 손절 우선(보수적). 모든 체결에 슬리피지·수수료.

export type BreakoutSetup = { idx: number; top: number; low: number };

/** 포지션과 무관한 돌파 스캔: i번째 봉 종가가 돌파 신호면 그 근거가 된 매집 셋업(박스), 아니면 null. */
export function breakoutScan(s: Series, p: Pick<AccumParams, 'volMult' | 'flatRange'>): (BreakoutSetup | null)[] {
  const { bars } = s;
  const W = ACCUM_FIXED.flatWindow;
  const out = new Array<BreakoutSetup | null>(bars.length).fill(null);
  let setup: BreakoutSetup | null = null;
  for (let i = 0; i < bars.length; i++) {
    if (accumSignal(s, i, { ...p, trail: 0 }) != null) {
      const box = bars.slice(i - W + 1, i + 1);
      setup = { idx: i, top: Math.max(...box.map((b) => b.high)), low: Math.min(...box.map((b) => b.low)) };
      continue;
    }
    if (!setup) continue;
    if (i - setup.idx > BREAKOUT_WAIT || bars[i].close < setup.low) setup = null;
    else if (bars[i].close > setup.top) {
      out[i] = setup;
      setup = null;
    }
  }
  return out;
}

/** 포지션과 무관한 진입 신호 배열 (i번째 = i번째 봉 종가 기준 신호). */
export function breakoutSignalArray(s: Series, p: Pick<AccumParams, 'volMult' | 'flatRange'>): boolean[] {
  return breakoutScan(s, p).map((x) => x != null);
}

export function trendExt10SignalArray(s: Series, bull: Map<string, boolean | null>): boolean[] {
  return s.bars.map((b, i) => entrySignal(s, i, bull.get(b.date), 'ext10', VARIANT_PARAMS.ext10));
}

export type TpSl = { kind: 'tpsl'; tp: number; sl: number; maxDays: number };
export type ExitSpec = { kind: 'trail'; trail: number } | TpSl;

/** 채택 기법 '돌파 + 익절10/손절20' — 매매 히스토리·실시간 가상매매·실시간 감시가 같이 쓴다. */
export const BO_TPSL = { signal: { volMult: 5, flatRange: 0.2 }, exit: { kind: 'tpsl', tp: 0.1, sl: 0.2, maxDays: 30 } as TpSl };
/** 가설 '박스돌파 + 익절20/손절5' (2026-11-29): 횡보 폭 ≤10% 박스 돌파(거래량 조건 없음) + 촘촘한 손절. 실시간 데이터로만 판정. */
export const BO_TIGHT = { signal: { volMult: 0, flatRange: 0.1 }, exit: { kind: 'tpsl', tp: 0.2, sl: 0.05, maxDays: 30 } as TpSl };
/** 실시간 가상매매의 장중 익절·손절 변형 → 규칙 (paper·watch·가상매매 화면 공용). */
export const TPSL_VARIANTS = { 'bo-tpsl': BO_TPSL, 'bo-tight': BO_TIGHT } as const;
export type TpslVariant = keyof typeof TPSL_VARIANTS;
export const isTpslVariant = (v: string): v is TpslVariant => v in TPSL_VARIANTS;

/** 진입 기준가(진입 봉 시가)로 익절·손절 가격. */
export const tpslPrices = (entryOpen: number, x: TpSl) => ({ tpPx: entryOpen * (1 + x.tp), slPx: entryOpen * (1 - x.sl) });

/**
 * 보유 중 j번째 봉 판정 (ent = 진입 봉). 손절·익절이면 체결가(슬리피지 반영), 보유 기간 초과면 'time'(다음 봉 시가 청산), 아니면 null.
 * 진입 봉 이후 시가가 이미 손절가 아래·익절가 위면(갭) 시가 체결, 그 외 같은 봉에서 둘 다 닿으면 손절 우선. slip = 그 포지션의 편도 슬리피지.
 */
export function tpslCheck(bars: Bar[], ent: number, j: number, x: TpSl, slip: number): { px: number; kind: 'tp' | 'sl' } | 'time' | null {
  const { tpPx, slPx } = tpslPrices(bars[ent].open, x);
  const b = bars[j], gap = j > ent; // 진입일은 시가에 샀으므로 시가 갭 없음
  // 갭: 시가에서 이미 한쪽을 넘었으면 장중 고가·저가보다 먼저 체결된다
  if (gap && b.open <= slPx) return { kind: 'sl', px: sellFill(b.open, slip) };
  if (gap && b.open >= tpPx) return { kind: 'tp', px: sellFill(b.open, slip) };
  if (b.low <= slPx) return { kind: 'sl', px: sellFill(slPx, slip) };
  if (b.high >= tpPx) return { kind: 'tp', px: sellFill(tpPx, slip) };
  if ((Date.parse(b.date) - Date.parse(bars[ent].date)) / 86_400_000 >= x.maxDays) return 'time';
  return null;
}

export function exitLabel(e: ExitSpec) {
  return e.kind === 'trail' ? `종가 고점−${e.trail * 100}%` : `익절+${e.tp * 100}%/손절−${e.sl * 100}%`;
}

/** 진입 신호 배열 + 청산 방식으로 가상매매. 종목당 동시 1포지션, 진입은 신호 다음 봉 시가. */
export function simulateExit(s: Series, signals: boolean[], exit: ExitSpec, btcOpen: Map<string, number>, btcLast: number): Trade[] {
  const { bars } = s;
  const out: Trade[] = [];
  const record = (signalIdx: number, entryIdx: number, exitIdx: number, exitPrice: number, open: boolean, btcExit: number | undefined) => {
    const e = bars[entryIdx];
    const adv = s.avgValue20[signalIdx];
    const entryPrice = buyFill(e.open, slipFor(adv));
    const b0 = btcOpen.get(e.date);
    out.push({
      market: s.market,
      signalDate: bars[signalIdx].date,
      entryDate: e.date,
      entryPrice,
      exitDate: bars[exitIdx].date,
      exitPrice,
      ret: netReturn(entryPrice, exitPrice),
      btcRet: b0 != null && btcExit != null ? btcExit / b0 - 1 : null,
      days: (Date.parse(bars[exitIdx].date) - Date.parse(e.date)) / 86_400_000,
      open,
      adv,
      slip: slipFor(adv),
    });
  };

  let i = 0;
  while (i < bars.length - 1) {
    if (!signals[i]) { i++; continue; }
    const sig = i, ent = i + 1, slip = slipFor(s.avgValue20[sig]);
    let exited = false;
    if (exit.kind === 'trail') {
      let peak = bars[ent].open;
      for (let j = ent; j < bars.length - 1; j++) {
        peak = Math.max(peak, bars[j].close);
        if (bars[j].close <= peak * (1 - exit.trail)) {
          record(sig, ent, j + 1, sellFill(bars[j + 1].open, slip), false, btcOpen.get(bars[j + 1].date));
          i = j + 1; // 청산 체결일 종가부터 다시 신호 탐색
          exited = true;
          break;
        }
      }
    } else {
      for (let j = ent; j < bars.length; j++) {
        const hit = tpslCheck(bars, ent, j, exit, slip);
        if (hit === null || (hit === 'time' && j + 1 >= bars.length)) continue;
        if (hit === 'time') {
          record(sig, ent, j + 1, sellFill(bars[j + 1].open, slip), false, btcOpen.get(bars[j + 1].date));
          j++;
        } else record(sig, ent, j, hit.px, false, btcOpen.get(bars[j].date));
        i = j; // 청산일 종가부터 다시 신호 탐색
        exited = true;
        break;
      }
    }
    if (!exited) {
      const last = bars.length - 1;
      record(sig, ent, last, sellFill(bars[last].close, slip), true, btcLast);
      break;
    }
  }
  return out;
}
