import { adx, ema, ichimoku, obv, rollingStd, rsi, sma, stochastic } from './indicators.mts';
import { buyFill, netReturn, sellFill, slipFor, type Series } from './strategy.mts';
import { getUniverse } from './techniques.mts';

// 차트 신호 연구 (회귀분석용): 차트 분석 기법을 "신호" 하나씩으로 떼어, 신호가 뜬 뒤 실제로 어떻게 움직였는지 과거 데이터로 집계한다.
// - 신호는 t일 종가까지의 봉만 보고 판정 (미래 데이터 누출 없음). 진입 = t+1일 시가 + 슬리피지, 수수료 양방향 (lib/strategy.mts와 같은 비용).
// - 매매 기법(익절·손절·필터 묶음)과 달리, 청산 규칙 없이 "N일 뒤 종가" / "±10% 중 먼저 닿은 쪽"만 본다.
// - 기준선(baseline) = 같은 유동성 조건의 "아무 날이나 샀을 때". 신호의 가치는 기준선과의 차이로 판단.

export const HORIZONS = [1, 3, 5, 10, 20] as const;
export type Horizon = (typeof HORIZONS)[number];
export const TOUCH = 0.1; // ±10% 먼저 닿기
export const TOUCH_DAYS = 20;
export const SIGNAL_MIN_ADV = 500_000_000; // 20일 평균 거래대금 하한 (매집·돌파 기법과 같은 5억)
export const COOLDOWN = 10; // 같은 종목·같은 신호는 10봉 안에 다시 세지 않음 (겹치는 표본 줄이기)

export type Ctx = {
  s: Series;
  o: number[]; h: number[]; l: number[]; c: number[]; v: number[];
  sma200: (number | null)[];
  rsi14: (number | null)[];
  macd: (number | null)[];
  macdSig: (number | null)[];
  bbUp: (number | null)[];
  bbLo: (number | null)[];
  bbWidth: (number | null)[];
  sma5: (number | null)[];
  stK: (number | null)[];
  stD: (number | null)[];
  tenkan: (number | null)[];
  kijun: (number | null)[];
  spanA: (number | null)[]; // t일에 보이는 구름 (t−26일 계산값)
  spanB: (number | null)[];
  adx: (number | null)[];
  pdi: (number | null)[];
  mdi: (number | null)[];
  obv: number[]; // 거래대금 기준
};

export function ctxOf(s: Series): Ctx {
  const b = s.bars;
  const c = b.map((x) => x.close);
  const e12 = ema(c, 12), e26 = ema(c, 26);
  const macd = c.map((_, i) => (e12[i] != null && e26[i] != null ? e12[i]! - e26[i]! : null));
  const firstMacd = macd.findIndex((x) => x != null);
  const sigTail = firstMacd < 0 ? [] : ema(macd.slice(firstMacd) as number[], 9);
  const macdSig = c.map((_, i) => (firstMacd >= 0 && i >= firstMacd ? sigTail[i - firstMacd] : null));
  const sd = rollingStd(c, 20);
  const bbUp = c.map((_, i) => (s.sma20[i] != null && sd[i] != null ? s.sma20[i]! + 2 * sd[i]! : null));
  const bbLo = c.map((_, i) => (s.sma20[i] != null && sd[i] != null ? s.sma20[i]! - 2 * sd[i]! : null));
  const h = b.map((x) => x.high), l = b.map((x) => x.low), v = b.map((x) => x.value);
  const st = stochastic(h, l, c, 14), ich = ichimoku(h, l), dmi = adx(h, l, c, 14);
  return {
    s, c, h, l, v,
    o: b.map((x) => x.open),
    sma200: sma(c, 200), rsi14: rsi(c, 14), macd, macdSig, bbUp, bbLo,
    bbWidth: c.map((_, i) => (sd[i] != null && s.sma20[i] ? (4 * sd[i]!) / s.sma20[i]! : null)),
    sma5: sma(c, 5), stK: st.k, stD: st.d, ...ich, adx: dmi.adx, pdi: dmi.pdi, mdi: dmi.mdi, obv: obv(c, v),
  };
}

const maxOf = (a: number[], from: number, to: number) => { let m = -Infinity; for (let j = Math.max(0, from); j <= to; j++) m = Math.max(m, a[j]); return m; };
const minOf = (a: number[], from: number, to: number) => { let m = Infinity; for (let j = Math.max(0, from); j <= to; j++) m = Math.min(m, a[j]); return m; };
const avgOf = (f: (j: number) => number, from: number, to: number) => { let s = 0; for (let j = from; j <= to; j++) s += f(j); return s / (to - from + 1); };
const argMin = (a: number[], from: number, to: number) => { let k = from; for (let j = from; j <= to; j++) if (a[j] < a[k]) k = j; return k; };
const argMax = (a: number[], from: number, to: number) => { let k = from; for (let j = from; j <= to; j++) if (a[j] > a[k]) k = j; return k; };
const body = (x: Ctx, j: number) => Math.abs(x.c[j] - x.o[j]);
const bull = (x: Ctx, j: number) => x.c[j] > x.o[j];
const bear = (x: Ctx, j: number) => x.c[j] < x.o[j];
const downtrend = (x: Ctx, j: number) => x.s.sma20[j] != null && x.c[j] < x.s.sma20[j]!;

/** 쌍바닥(W): 직전 45봉에서 두 저점(8봉 이상 떨어짐, 차이 ≤ 3%)과 그 사이 최고가(넥라인). */
function doubleBottom(x: Ctx, i: number) {
  if (i < 46) return null;
  const a = argMin(x.l, i - 45, i - 2);
  let b = -1;
  for (let j = i - 45; j <= i - 2; j++) if (Math.abs(j - a) >= 8 && (b < 0 || x.l[j] < x.l[b])) b = j;
  if (b < 0) return null;
  const p = Math.min(a, b), q = Math.max(a, b);
  if (Math.abs(x.l[b] - x.l[a]) / x.l[a] > 0.03) return null;
  const nIdx = argMax(x.h, p + 1, q - 1), N = x.h[nIdx];
  if (N < x.l[a] * 1.08) return null;
  if (q + 1 <= i - 1 && maxOf(x.h, q + 1, i - 1) > N) return null; // 아직 넥라인 안 넘었어야
  return { p, q, N, nIdx, bottom: Math.min(x.l[a], x.l[b]) };
}

/** 삼각수렴: 직전 30봉을 앞·뒤 15봉으로 나눠 고점은 낮아지고 저점은 높아짐, 뒤 범위 ≤ 앞 범위 × 60%. */
function triangle(x: Ctx, i: number) {
  if (i < 31) return null;
  const f0 = i - 30, f1 = i - 16, b0 = i - 15, b1 = i - 1;
  const fh = argMax(x.h, f0, f1), bh = argMax(x.h, b0, b1), fl = argMin(x.l, f0, f1), bl = argMin(x.l, b0, b1);
  if (!(x.h[bh] < x.h[fh] && x.l[bl] > x.l[fl])) return null;
  if (x.h[bh] - x.l[bl] > (x.h[fh] - x.l[fl]) * 0.6) return null;
  return { fh, bh, fl, bl, top: x.h[bh] };
}

/** 상승 깃발: 깃대(직전 25~8봉 저점 → 직전 10봉 고점 +30% 이상) 뒤 7봉 좁은 횡보(범위 ≤ 12%, 깃대 꼭대기 −15% 이내). */
function flag(x: Ctx, i: number) {
  if (i < 26) return null;
  const poleLo = minOf(x.l, i - 25, i - 8), topIdx = argMax(x.h, i - 10, i - 1), top = x.h[topIdx];
  if (top / poleLo < 1.3) return null;
  if (topIdx > i - 4) return null; // 꼭대기 뒤 최소 3봉 쉬어야
  const fh = maxOf(x.h, topIdx + 1, i - 1), fl = minOf(x.l, topIdx + 1, i - 1);
  if ((fh - fl) / fl > 0.12 || fl < top * 0.85) return null;
  return { poleLo, top, topIdx, fh, fl };
}

/** RSI 강세 다이버전스: 직전 30~5봉 최저점 A보다 오늘 저가가 낮거나 같은데 RSI는 A보다 5 이상 높음. */
function rsiDiv(x: Ctx, i: number) {
  if (i < 31) return null;
  const a = argMin(x.l, i - 30, i - 5);
  if (x.rsi14[a] == null || x.rsi14[i] == null || x.rsi14[a]! >= 35) return null;
  if (!(x.l[i] <= x.l[a] && x.rsi14[i]! >= x.rsi14[a]! + 5)) return null;
  return { a };
}

const cloudTop = (x: Ctx, j: number) => (x.spanA[j] == null || x.spanB[j] == null ? null : Math.max(x.spanA[j]!, x.spanB[j]!));

/** 피보나치 되돌림 구간: 직전 60봉의 최고가와, 그 전 최저가. 상승폭 30% 이상일 때만. */
function fibSwing(x: Ctx, i: number) {
  if (i < 61) return null;
  let hIdx = i - 60;
  for (let j = i - 60; j <= i - 1; j++) if (x.h[j] >= x.h[hIdx]) hIdx = j;
  if (hIdx <= i - 60) return null;
  const H = x.h[hIdx], L = minOf(x.l, i - 60, hIdx - 1);
  if ((H - L) / L < 0.3) return null;
  const at = (r: number) => H - (H - L) * r;
  return { H, L, hIdx, f382: at(0.382), f50: at(0.5), f618: at(0.618), f786: at(0.786) };
}

export type SignalLevel = { price: number; label: string };
export type SignalZone = { from: number; to: number; lo: number; hi: number; label: string }; // 봉 인덱스(종목 시리즈 기준)
export type SignalSegment = { from: number; p1: number; to: number; p2: number; label?: string }; // 사선 (추세선·수렴선)
export type Overlay = 'sma200' | 'bb' | 'sma5' | 'ichimoku';
export type SubPanel = 'rsi' | 'macd' | 'stoch' | 'adx' | 'obv';
export type ChartSignal = {
  key: string;
  name: string;
  group: string;
  chart: string; // 차트에서 어떻게 보이나 (한 줄)
  rule: string[]; // 이 프로젝트의 정확한 판정 조건
  read: string[]; // 해석·쓰는 법
  traps: string[]; // 주의할 점
  detect: (x: Ctx, i: number) => boolean;
  levels?: (x: Ctx, i: number) => SignalLevel[];
  zones?: (x: Ctx, i: number) => SignalZone[]; // 차트에 색칠할 구간 (박스·되돌림 구간)
  segments?: (x: Ctx, i: number) => SignalSegment[]; // 차트에 그릴 사선
  overlay?: Overlay[]; // 차트에 더 그릴 선
  sub?: SubPanel; // 아래 보조 패널
};

export const SIGNAL_GROUPS = ['이동평균', '지지·저항·패턴', '거래량·캔들', '보조지표'] as const;

export const SIGNALS: ChartSignal[] = [
  // ── 이동평균 ─────────────────────────────────────────
  {
    key: 'ma20-cross', name: '20일선 상향 돌파', group: '이동평균',
    chart: '20일 이동평균선 아래에 있던 종가가 선을 뚫고 위에서 마감.',
    rule: ['전일 종가 < 전일 20일선', '당일 종가 > 당일 20일선'],
    read: ['단기 추세가 하락·횡보에서 상승으로 바뀌는 첫 신호로 많이 씀.', '20일선은 약 한 달 평균 매수가 → 그 위로 올라섰다는 건 최근 한 달 산 사람 대부분이 이익 구간이라는 뜻.'],
    traps: ['횡보장에서는 선 위아래를 계속 오가며 신호가 잦고 대부분 실패(휩소).', '선이 아래로 기울어 있으면 돌파해도 다시 밀리는 경우가 많음.'],
    detect: (x, i) => x.s.sma20[i - 1] != null && x.s.sma20[i] != null && x.c[i - 1] < x.s.sma20[i - 1]! && x.c[i] > x.s.sma20[i]!,
  },
  {
    key: 'golden-20-50', name: '골든크로스 (20/50일)', group: '이동평균',
    chart: '짧은 20일선이 긴 50일선을 아래에서 위로 교차.',
    rule: ['전일 20일선 ≤ 전일 50일선', '당일 20일선 > 당일 50일선'],
    read: ['중기 추세 전환 신호. 가격이 이미 꽤 오른 뒤에 나오는 후행 신호.'],
    traps: ['교차 시점엔 이미 바닥에서 많이 오른 상태라 "늦은 매수"가 되기 쉬움.', '횡보장에선 골든·데드크로스가 반복.'],
    detect: (x, i) => x.s.sma50[i - 1] != null && x.s.sma20[i - 1]! <= x.s.sma50[i - 1]! && x.s.sma20[i]! > x.s.sma50[i]!,
  },
  {
    key: 'golden-50-200', name: '골든크로스 (50/200일)', group: '이동평균',
    chart: '50일선이 200일선(약 7개월 평균)을 아래에서 위로 교차 — 흔히 말하는 "대형 골든크로스".',
    rule: ['전일 50일선 ≤ 전일 200일선', '당일 50일선 > 당일 200일선'],
    read: ['장기 추세가 상승으로 바뀌었다는 신호. 드물게 나옴.'],
    traps: ['매우 늦은 신호 — 바닥 대비 수십 % 오른 뒤인 경우가 많음.', '표본이 적어 통계가 흔들림.'],
    detect: (x, i) => x.sma200[i - 1] != null && x.s.sma50[i - 1]! <= x.sma200[i - 1]! && x.s.sma50[i]! > x.sma200[i]!,
    overlay: ['sma200'],
  },
  {
    key: 'ma-aligned', name: '정배열 시작', group: '이동평균',
    chart: '위에서부터 종가 > 20일선 > 50일선 > 200일선 순서로 처음 줄을 선 날.',
    rule: ['당일: 종가 > 20일선 > 50일선 > 200일선', '전일에는 이 순서가 아니었음'],
    read: ['단기·중기·장기 추세가 모두 위를 향한 상태의 시작. 추세추종 기법의 기본 진입 조건.'],
    traps: ['정배열 직후 단기 과열로 눌림이 자주 옴.'],
    detect: (x, i) => {
      const ok = (k: number) => x.sma200[k] != null && x.c[k] > x.s.sma20[k]! && x.s.sma20[k]! > x.s.sma50[k]! && x.s.sma50[k]! > x.sma200[k]!;
      return ok(i) && !ok(i - 1);
    },
    overlay: ['sma200'],
  },
  {
    key: 'ma20-pullback', name: '상승 중 20일선 눌림 지지', group: '이동평균',
    chart: '상승 추세(20일선 > 50일선, 20일선 우상향)에서 저가가 20일선까지 내려왔다가 종가는 선 위에서 마감.',
    rule: ['20일선 > 50일선, 20일선이 5일 전보다 높음', '당일 저가 ≤ 20일선 × 1.01', '당일 종가 > 20일선, 전일 종가 > 전일 20일선'],
    read: ['"추세는 살아 있고 가격만 잠깐 쉬었다"는 눌림목 매수. 지지선 근처라 손절 기준이 명확(20일선 이탈).'],
    traps: ['지지가 무너지는 날엔 그대로 하락 추세 전환 — 손절 기준을 반드시 같이 써야 함.'],
    detect: (x, i) => {
      const a = x.s.sma20[i], b = x.s.sma50[i], a5 = x.s.sma20[i - 5], a1 = x.s.sma20[i - 1];
      return i >= 5 && a != null && b != null && a5 != null && a1 != null && a > b && a > a5 && x.l[i] <= a * 1.01 && x.c[i] > a && x.c[i - 1] > a1;
    },
    levels: (x, i) => [{ price: x.s.sma20[i]!, label: '20일선 (지지)' }],
  },
  // ── 지지·저항·패턴 ────────────────────────────────────
  {
    key: 'box-breakout', name: '박스권 상단 돌파', group: '지지·저항·패턴',
    chart: '20일 동안 위아래 20% 이내에서 움직이던 가격(박스)이 박스 천장을 뚫고 위에서 마감.',
    rule: ['직전 20봉의 (최고가 − 최저가) ÷ 최저가 ≤ 20%', '당일 종가 > 직전 20봉 최고가'],
    read: ['오래 막혔던 저항(박스 상단)을 넘으면 그 위엔 물린 매물이 적어 한 번에 오르기 쉽다는 논리.', '돌파 후 박스 상단은 지지선 역할 → 다시 박스 안으로 들어오면 실패로 봄.'],
    traps: ['돌파 다음 날 바로 박스 안으로 되돌아오는 "가짜 돌파"가 흔함.', '거래량 없이 뚫는 돌파는 신뢰도가 낮다고들 함 (거래량 신호와 같이 보기).'],
    detect: (x, i) => {
      if (i < 21) return false;
      const hh = maxOf(x.h, i - 20, i - 1), ll = minOf(x.l, i - 20, i - 1);
      return (hh - ll) / ll <= 0.2 && x.c[i] > hh;
    },
    levels: (x, i) => [{ price: maxOf(x.h, i - 20, i - 1), label: '박스 상단' }],
    zones: (x, i) => [{ from: i - 20, to: i - 1, lo: minOf(x.l, i - 20, i - 1), hi: maxOf(x.h, i - 20, i - 1), label: '박스 (20일)' }],
  },
  {
    key: 'high60-breakout', name: '60일 신고가 돌파', group: '지지·저항·패턴',
    chart: '종가가 직전 60일(약 3개월) 동안의 최고가를 넘어 마감.',
    rule: ['당일 종가 > 직전 60봉 최고가'],
    read: ['"새로 높은 가격" = 그 기간 산 사람 전원이 이익 → 팔 압력이 적다는 모멘텀 논리.'],
    traps: ['이미 많이 오른 뒤라 급락 위험도 큼. 코인은 신고가 직후 되돌림 폭이 큼.'],
    detect: (x, i) => i >= 61 && x.c[i] > maxOf(x.h, i - 60, i - 1),
    levels: (x, i) => [{ price: maxOf(x.h, i - 60, i - 1), label: '60일 고점' }],
    zones: (x, i) => [{ from: i - 60, to: i - 1, lo: minOf(x.l, i - 60, i - 1), hi: maxOf(x.h, i - 60, i - 1), label: '직전 60일 가격 범위' }],
  },
  {
    key: 'fib-retrace', name: '피보나치 되돌림 반등', group: '지지·저항·패턴',
    chart: '30% 이상 오른 뒤 내려오다가 상승폭의 50~61.8% 지점(되돌림 구간)에서 양봉으로 반등.',
    rule: ['직전 60봉 최고가 H, 그 이전 최저가 L, (H − L) ÷ L ≥ 30%', '당일 저가 ≤ 0.5 되돌림(H − 0.5 × (H − L))', 'H 이후 저가가 0.786 되돌림 아래로 내려간 적 없음', '당일 양봉(종가 > 시가), 종가 ≥ 0.618 되돌림'],
    read: ['큰 상승 뒤 절반 정도 되돌리면 다시 사려는 사람이 많다는 경험칙. 0.382/0.5/0.618이 자주 쓰는 비율.', '손절 기준(0.786 아래)과 목표(직전 고점 H)가 차트에 바로 그려짐.'],
    traps: ['비율 자체엔 근거가 약하고, 구간을 어떻게 잡느냐(스윙 고점·저점)에 따라 결과가 크게 달라짐.'],
    detect: (x, i) => {
      const f = fibSwing(x, i);
      if (!f) return false;
      return x.l[i] <= f.f50 && minOf(x.l, f.hIdx + 1, i) >= f.f786 && x.c[i] > x.o[i] && x.c[i] >= f.f618;
    },
    levels: (x, i) => {
      const f = fibSwing(x, i)!;
      return [{ price: f.H, label: '직전 고점' }, { price: f.L, label: '상승 시작점' }, { price: f.f786, label: '0.786 (손절 기준)' }];
    },
    zones: (x, i) => {
      const f = fibSwing(x, i)!;
      return [{ from: f.hIdx, to: i, lo: f.f618, hi: f.f50, label: '되돌림 0.5~0.618' }];
    },
  },
  // ── 거래량·캔들 ──────────────────────────────────────
  {
    key: 'volume-surge', name: '거래량 급증 양봉', group: '거래량·캔들',
    chart: '평소(20일 평균)의 3배 넘는 거래대금이 터지며 전일보다 올라 양봉 마감.',
    rule: ['당일 거래대금 ≥ 직전 20봉 평균 거래대금 × 3', '종가 > 시가, 종가 > 전일 종가'],
    read: ['큰 자금이 들어왔다는 흔적. 추세 시작 신호로 보는 경우가 많음.'],
    traps: ['코인은 펌핑(단발 급등) 후 바로 꺼지는 경우가 많아 "다음 날부터"는 오히려 약할 수 있음.'],
    detect: (x, i) => i >= 21 && x.v[i] >= 3 * avgOf((j) => x.v[j], i - 20, i - 1) && x.c[i] > x.o[i] && x.c[i] > x.c[i - 1],
  },
  {
    key: 'long-bull', name: '장대양봉', group: '거래량·캔들',
    chart: '몸통이 10% 이상이고 평소 몸통의 3배 이상인 큰 양봉, 고가 근처에서 마감.',
    rule: ['(종가 − 시가) ÷ 시가 ≥ 10%', '몸통 ≥ 직전 20봉 평균 몸통 × 3', '윗꼬리 ≤ 하루 범위의 25%'],
    read: ['매수세가 하루 종일 우세했다는 뜻. 저항 돌파와 겹치면 강한 신호로 봄.'],
    traps: ['다음 날 갭 상승 후 밀리는 "고점 매수"가 되기 쉬움.'],
    detect: (x, i) => {
      if (i < 21) return false;
      const body = x.c[i] - x.o[i];
      return body / x.o[i] >= 0.1 && body >= 3 * avgOf((j) => Math.abs(x.c[j] - x.o[j]), i - 20, i - 1) && x.h[i] - x.c[i] <= (x.h[i] - x.l[i]) * 0.25;
    },
  },
  {
    key: 'bull-engulfing', name: '상승 장악형', group: '거래량·캔들',
    chart: '하락 중 음봉 다음 날, 그 음봉 몸통을 통째로 감싸는 양봉.',
    rule: ['전일 음봉, 전일 종가 < 전일 20일선 (하락 구간)', '당일 양봉, 당일 시가 ≤ 전일 종가, 당일 종가 ≥ 전일 시가'],
    read: ['팔던 힘을 사는 힘이 하루 만에 뒤집었다는 반전 신호.'],
    traps: ['일봉 하나짜리 패턴이라 자주 나오고, 하락 추세가 강하면 그냥 쉬어가는 반등으로 끝남.'],
    detect: (x, i) => x.s.sma20[i - 1] != null && x.c[i - 1] < x.o[i - 1] && x.c[i - 1] < x.s.sma20[i - 1]! && x.c[i] > x.o[i] && x.o[i] <= x.c[i - 1] && x.c[i] >= x.o[i - 1],
  },
  {
    key: 'hammer', name: '망치형 (아래꼬리 반등)', group: '거래량·캔들',
    chart: '하락 중 긴 아래꼬리를 달고 몸통은 위쪽에 작게 남은 캔들 — 장중 크게 밀렸다가 회복.',
    rule: ['종가 < 20일선, 종가 < 5일 전 종가 (하락 구간)', '아래꼬리 ≥ 하루 범위의 60%, 아래꼬리 ≥ 몸통 × 2', '윗꼬리 ≤ 몸통과 하루 범위의 10% 중 큰 값'],
    read: ['저가에서 사려는 사람이 많았다는 흔적. 바닥 신호로 많이 쓰임.'],
    traps: ['하락 추세 중간에도 수시로 나옴. 다음 날 확인(양봉) 없이 쓰면 신뢰도 낮음.'],
    detect: (x, i) => {
      if (i < 5 || x.s.sma20[i] == null) return false;
      const body = Math.abs(x.c[i] - x.o[i]), range = x.h[i] - x.l[i];
      const lower = Math.min(x.o[i], x.c[i]) - x.l[i], upper = x.h[i] - Math.max(x.o[i], x.c[i]);
      return range > 0 && x.c[i] < x.s.sma20[i]! && x.c[i] < x.c[i - 5] && lower >= range * 0.6 && lower >= body * 2 && upper <= Math.max(body, range * 0.1);
    },
  },
  // ── 보조지표 ─────────────────────────────────────────
  {
    key: 'rsi-rebound', name: 'RSI 과매도 탈출', group: '보조지표',
    chart: 'RSI(14일)가 30 아래(과매도)에 있다가 30 위로 올라온 날.',
    rule: ['전일 RSI14 < 30', '당일 RSI14 ≥ 30'],
    read: ['RSI = 최근 14일 상승폭 ÷ (상승폭 + 하락폭) × 100. 30 아래는 "너무 많이 빠졌다"는 뜻으로, 거기서 벗어날 때 반등 매수.'],
    traps: ['강한 하락장에선 과매도가 오래 지속되고, 탈출 후에도 다시 빠지는 경우가 많음.'],
    detect: (x, i) => x.rsi14[i - 1] != null && x.rsi14[i] != null && x.rsi14[i - 1]! < 30 && x.rsi14[i]! >= 30,
    sub: 'rsi',
  },
  {
    key: 'macd-cross', name: 'MACD 골든크로스 (0선 아래)', group: '보조지표',
    chart: 'MACD선(12일 EMA − 26일 EMA)이 시그널선(MACD의 9일 EMA)을 위로 교차, 둘 다 0 아래.',
    rule: ['전일 MACD ≤ 전일 시그널', '당일 MACD > 당일 시그널', '당일 MACD < 0 (하락 구간에서 나온 교차)'],
    read: ['하락 속도가 줄고 상승으로 돌아서는 모멘텀 전환. 0선 아래 교차는 "바닥권 전환"으로 해석.'],
    traps: ['이동평균의 이동평균이라 늦고, 횡보장에선 교차가 잦음.'],
    detect: (x, i) => x.macdSig[i - 1] != null && x.macdSig[i] != null && x.macd[i - 1]! <= x.macdSig[i - 1]! && x.macd[i]! > x.macdSig[i]! && x.macd[i]! < 0,
    sub: 'macd',
  },
  {
    key: 'bb-lower', name: '볼린저 하단 복귀', group: '보조지표',
    chart: '20일선 ± 표준편차 2배로 그린 밴드에서, 하단 밖으로 나갔던 종가가 다시 밴드 안으로 들어온 날.',
    rule: ['전일 종가 < 전일 하단밴드 (20일선 − 2σ)', '당일 종가 > 당일 하단밴드'],
    read: ['통계적으로 "평소보다 지나치게 빠진" 상태에서 평균(20일선) 쪽으로 돌아오려는 성질을 노림.'],
    traps: ['추세 하락에선 밴드 하단을 타고 계속 내려감 (밴드 워킹).'],
    detect: (x, i) => x.bbLo[i - 1] != null && x.bbLo[i] != null && x.c[i - 1] < x.bbLo[i - 1]! && x.c[i] > x.bbLo[i]!,
    overlay: ['bb'],
  },
  {
    key: 'bb-squeeze', name: '볼린저 수축 후 상단 돌파', group: '보조지표',
    chart: '밴드 폭이 최근 6개월 중 가장 좁은 수준까지 줄어든 뒤(조용한 구간), 종가가 상단밴드를 뚫음.',
    rule: ['전일 밴드폭(4σ ÷ 20일선)이 직전 120봉 중 하위 10%', '당일 종가 > 당일 상단밴드 (20일선 + 2σ)'],
    read: ['변동성은 줄었다 커지기를 반복 → 조용하다가 위로 터지는 첫날을 잡는 방식. 박스권 돌파와 비슷한 생각.'],
    traps: ['첫 돌파 방향이 금방 뒤집히는 경우도 많음.'],
    detect: (x, i) => {
      if (i < 121 || x.bbWidth[i - 1] == null || x.bbUp[i] == null) return false;
      let below = 0, cnt = 0;
      for (let j = i - 120; j <= i - 1; j++) if (x.bbWidth[j] != null) { cnt++; if (x.bbWidth[j]! <= x.bbWidth[i - 1]!) below++; }
      return cnt >= 100 && below <= cnt * 0.1 && x.c[i] > x.bbUp[i]!;
    },
    overlay: ['bb'],
  },
  // ── 추가 기준 (2026-11-29) ───────────────────────────
  {
    key: 'ma5-20-cross', name: '단기 골든크로스 (5/20일)', group: '이동평균',
    chart: '5일선(1주 평균)이 20일선(1달 평균)을 아래에서 위로 교차.',
    rule: ['전일 5일선 ≤ 전일 20일선', '당일 5일선 > 당일 20일선'],
    read: ['20/50보다 빠른 단기 추세 전환 신호. 신호가 잦고 빨리 나옴.'],
    traps: ['빠른 만큼 가짜 신호도 많음 (횡보장 휩소).'],
    detect: (x, i) => x.sma5[i - 1] != null && x.s.sma20[i - 1] != null && x.sma5[i - 1]! <= x.s.sma20[i - 1]! && x.sma5[i]! > x.s.sma20[i]!,
    overlay: ['sma5'],
  },
  {
    key: 'ma200-cross', name: '200일선 상향 돌파', group: '이동평균',
    chart: '약 7개월 평균인 200일선 아래 있던 종가가 선 위로 올라와 마감.',
    rule: ['전일 종가 < 전일 200일선', '당일 종가 > 당일 200일선'],
    read: ['장기 하락장을 벗어나는 첫 신호로 많이 봄. 200일선 위/아래를 강세장/약세장 구분선으로 쓰는 사람이 많음.'],
    traps: ['200일선 근처에서 몇 번 오르내리는 경우가 흔함.'],
    detect: (x, i) => x.sma200[i - 1] != null && x.c[i - 1] < x.sma200[i - 1]! && x.c[i] > x.sma200[i]!,
    overlay: ['sma200'],
  },
  {
    key: 'disparity-rebound', name: '이격도 과매도 반등', group: '이동평균',
    chart: '종가가 20일선보다 15% 넘게 아래로 벌어진 뒤(이격도 85 이하), 양봉으로 전일 고가를 넘어 마감.',
    rule: ['전일 종가 ≤ 전일 20일선 × 0.85 (이격도 85 이하)', '당일 양봉, 당일 종가 > 전일 고가'],
    read: ['평균에서 너무 멀어진 가격은 평균 쪽으로 돌아오려 한다는 생각. 급락 후 첫 강한 반등을 노림.'],
    traps: ['폭락 종목은 이격이 더 벌어질 수 있음 (떨어지는 칼날).'],
    detect: (x, i) => x.s.sma20[i - 1] != null && x.c[i - 1] <= x.s.sma20[i - 1]! * 0.85 && bull(x, i) && x.c[i] > x.h[i - 1],
    levels: (x, i) => [{ price: x.s.sma20[i - 1]! * 0.85, label: '20일선 −15%' }],
  },
  {
    key: 'double-bottom', name: '쌍바닥 (W) 넥라인 돌파', group: '지지·저항·패턴',
    chart: '비슷한 가격에서 두 번 바닥을 찍고(W 모양), 두 바닥 사이 고점(넥라인)을 종가로 돌파.',
    rule: ['직전 45봉 안 두 저점: 8봉 이상 떨어져 있고 가격 차이 ≤ 3%', '두 저점 사이 최고가(넥라인) ≥ 저점 × 1.08', '두 번째 바닥 이후 넥라인을 넘은 적 없음', '당일 종가 > 넥라인'],
    read: ['같은 가격에서 두 번 버텼다 = 그 가격에 사려는 사람이 많다. 넥라인 돌파로 반전 확인.', '목표가는 흔히 넥라인 + (넥라인 − 바닥).'],
    traps: ['넥라인 돌파 후 다시 넥라인 아래로 밀리는 경우 많음.', '두 바닥의 기준(기간·차이)에 따라 결과가 달라짐.'],
    detect: (x, i) => { const d = doubleBottom(x, i); return !!d && x.c[i] > d.N; },
    levels: (x, i) => { const d = doubleBottom(x, i)!; return [{ price: d.N, label: '넥라인' }, { price: d.bottom, label: '바닥' }]; },
    zones: (x, i) => { const d = doubleBottom(x, i)!; return [{ from: d.p, to: d.q, lo: d.bottom, hi: d.N, label: 'W 바닥' }]; },
  },
  {
    key: 'triangle-breakout', name: '삼각수렴 돌파', group: '지지·저항·패턴',
    chart: '고점은 점점 낮아지고 저점은 점점 높아지며 폭이 좁아지다가(삼각형), 위쪽으로 뚫고 마감.',
    rule: ['직전 30봉을 앞 15봉 / 뒤 15봉으로 나눔', '뒤 고점 < 앞 고점, 뒤 저점 > 앞 저점 (수렴)', '뒤 15봉 범위 ≤ 앞 15봉 범위 × 60%', '당일 종가 > 뒤 15봉 최고가'],
    read: ['사는 쪽·파는 쪽 힘이 맞서며 좁아지다가 한쪽으로 터지는 모양. 위로 터지면 매수.'],
    traps: ['아래로 터지는 경우도 많고, 위로 터진 뒤 되돌림도 잦음.'],
    detect: (x, i) => { const t = triangle(x, i); return !!t && x.c[i] > t.top; },
    segments: (x, i) => { const t = triangle(x, i)!; return [{ from: t.fh, p1: x.h[t.fh], to: t.bh, p2: x.h[t.bh], label: '고점 낮아짐' }, { from: t.fl, p1: x.l[t.fl], to: t.bl, p2: x.l[t.bl], label: '저점 높아짐' }]; },
    levels: (x, i) => [{ price: triangle(x, i)!.top, label: '수렴 상단' }],
  },
  {
    key: 'bull-flag', name: '상승 깃발', group: '지지·저항·패턴',
    chart: '짧은 기간 30% 넘게 급등(깃대)한 뒤 좁게 쉬다가(깃발), 쉬던 구간 위로 다시 뚫고 마감.',
    rule: ['깃대: 직전 25~8봉 저점 대비 직전 10봉 고점 +30% 이상', '깃발: 꼭대기 이후 3봉 이상, 범위 ≤ 12%, 저점 ≥ 꼭대기 × 0.85', '당일 종가 > 깃발 구간 최고가'],
    read: ['급등 후 차익 매물을 소화하고 다시 오르는 "추세 지속" 패턴.'],
    traps: ['깃발이 길어지거나 깊어지면 추세가 끝난 것일 수 있음.'],
    detect: (x, i) => { const f = flag(x, i); return !!f && x.c[i] > f.fh; },
    zones: (x, i) => { const f = flag(x, i)!; return [{ from: f.topIdx + 1, to: i - 1, lo: f.fl, hi: f.fh, label: '깃발' }]; },
    levels: (x, i) => [{ price: flag(x, i)!.poleLo, label: '깃대 시작' }],
  },
  {
    key: 'gap-up', name: '갭 상승 유지', group: '지지·저항·패턴',
    chart: '시가가 전일 고가보다 2% 넘게 위에서 시작하고(갭), 장중에도 갭을 메우지 않은 채 양봉 마감.',
    rule: ['당일 시가 > 전일 고가 × 1.02', '당일 저가 > 전일 고가 (갭 안 메움)', '당일 양봉'],
    read: ['밤사이(코인은 KST 9시 기준) 강한 매수세가 몰렸다는 뜻. 메우지 않은 갭은 지지 구간이 됨.'],
    traps: ['업비트 일봉에서는 2017~2026 전 종목에서 한 번도 나오지 않음 — 24시간 거래라 다음 봉 시가 ≈ 전일 종가. 주식 차트용 개념으로만 참고.'],
    detect: (x, i) => x.o[i] > x.h[i - 1] * 1.02 && x.l[i] > x.h[i - 1] && bull(x, i),
    zones: (x, i) => [{ from: i - 1, to: i, lo: x.h[i - 1], hi: x.l[i], label: '갭' }],
  },
  {
    key: 'support-bounce', name: '전저점 지지 반등', group: '지지·저항·패턴',
    chart: '두세 달 전 바닥(전저점) 근처까지 내려왔다가 양봉으로 반등.',
    rule: ['전저점 = 직전 60~11봉 최저가', '당일 저가가 전저점 ±3% 안', '직전 10봉 동안 전저점 × 0.97 아래로 내려간 적 없음', '당일 양봉, 종가 > 전저점 × 1.03'],
    read: ['예전 바닥에서 샀던 사람·기다리던 사람이 다시 사는 자리라는 지지선 개념.'],
    traps: ['지지선이 깨지면 손절이 몰려 급락하기 쉬움.'],
    detect: (x, i) => {
      if (i < 61) return false;
      const L = minOf(x.l, i - 60, i - 11);
      return x.l[i] <= L * 1.03 && x.l[i] >= L * 0.97 && minOf(x.l, i - 10, i - 1) >= L * 0.97 && bull(x, i) && x.c[i] > L * 1.03;
    },
    levels: (x, i) => [{ price: minOf(x.l, i - 60, i - 11), label: '전저점' }],
  },
  {
    key: 'high52-breakout', name: '52주 신고가', group: '지지·저항·패턴',
    chart: '종가가 지난 1년(365일) 최고가를 넘어 마감.',
    rule: ['당일 종가 > 직전 365봉 최고가'],
    read: ['1년 동안 산 사람 전원이 이익 → 위에 물린 매물이 없음. 강한 종목만 나오는 신호.'],
    traps: ['코인은 1년 신고가 근처에서 변동성이 매우 큼.'],
    detect: (x, i) => i >= 366 && x.c[i] > maxOf(x.h, i - 365, i - 1),
    levels: (x, i) => [{ price: maxOf(x.h, i - 365, i - 1), label: '52주 고점' }],
  },
  {
    key: 'three-soldiers', name: '적삼병', group: '거래량·캔들',
    chart: '하락 뒤 양봉 3개가 연달아, 매일 더 높게 마감 (계단식).',
    rule: ['3봉 전 종가 < 20일선 (하락 구간)', '최근 3봉 모두 양봉, 몸통 ≥ 2%', '종가가 매일 높아짐, 시가는 전일 몸통 안', '윗꼬리 ≤ 몸통의 50%'],
    read: ['사흘 연속 사는 힘이 이겼다는 강한 반전 신호.'],
    traps: ['이미 많이 오른 상태라 다음 날 쉬어가는 경우가 많음.'],
    detect: (x, i) => {
      if (i < 4 || !downtrend(x, i - 3)) return false;
      for (let j = i - 2; j <= i; j++) {
        if (!bull(x, j) || body(x, j) / x.o[j] < 0.02 || x.h[j] - x.c[j] > body(x, j) * 0.5) return false;
        if (j > i - 2 && !(x.c[j] > x.c[j - 1] && x.o[j] >= x.o[j - 1] && x.o[j] <= x.c[j - 1])) return false;
      }
      return true;
    },
  },
  {
    key: 'morning-star', name: '샛별형', group: '거래량·캔들',
    chart: '하락 중 긴 음봉 → 작은 캔들(별) → 긴 양봉이 첫 음봉 몸통 절반 위로 회복.',
    rule: ['첫째 날: 음봉, 몸통 ≥ 4%, 종가 < 20일선', '둘째 날: 몸통 ≤ 첫째 날 몸통의 30%, 몸통 위쪽 ≤ 첫째 날 종가 × 1.01', '셋째 날(당일): 양봉, 종가 > 첫째 날 몸통 중간'],
    read: ['긴 하락 → 망설임(별) → 반전. 세 캔들로 확인하는 바닥 신호.'],
    traps: ['세 번째 양봉이 약하면 그냥 쉬어가는 반등일 수 있음.'],
    detect: (x, i) => {
      if (i < 3) return false;
      const a = i - 2, b = i - 1;
      return bear(x, a) && body(x, a) / x.o[a] >= 0.04 && downtrend(x, a) && body(x, b) <= body(x, a) * 0.3 && Math.max(x.o[b], x.c[b]) <= x.c[a] * 1.01 && bull(x, i) && x.c[i] > (x.o[a] + x.c[a]) / 2;
    },
  },
  {
    key: 'bull-harami', name: '상승 잉태형', group: '거래량·캔들',
    chart: '하락 중 긴 음봉 다음 날, 그 몸통 안에 쏙 들어가는 작은 양봉.',
    rule: ['전일: 음봉, 몸통 ≥ 4%, 종가 < 20일선', '당일: 양봉, 시가 > 전일 종가, 종가 < 전일 시가 (전일 몸통 안)'],
    read: ['하락 힘이 갑자기 약해졌다는 신호. 장악형보다 약한 반전 신호.'],
    traps: ['다음 날 확인 없이는 신뢰도 낮음.'],
    detect: (x, i) => i >= 2 && bear(x, i - 1) && body(x, i - 1) / x.o[i - 1] >= 0.04 && downtrend(x, i - 1) && bull(x, i) && x.o[i] > x.c[i - 1] && x.c[i] < x.o[i - 1],
  },
  {
    key: 'stoch-cross', name: '스토캐스틱 과매도 교차', group: '보조지표',
    chart: '스토캐스틱 %K가 20 아래(과매도)에서 %D를 위로 교차.',
    rule: ['슬로우 스토캐스틱 (14, 3, 3)', '전일 %K ≤ 전일 %D, 당일 %K > 당일 %D', '당일 %D < 20'],
    read: ['스토캐스틱 = 최근 14일 범위 안에서 종가 위치(0~100). 바닥권에서 위로 꺾이는 순간을 잡음.'],
    traps: ['하락 추세에서는 과매도 교차가 반복되며 계속 내려갈 수 있음.'],
    detect: (x, i) => x.stD[i - 1] != null && x.stK[i - 1]! <= x.stD[i - 1]! && x.stK[i]! > x.stD[i]! && x.stD[i]! < 20,
    sub: 'stoch',
  },
  {
    key: 'rsi-divergence', name: 'RSI 강세 다이버전스', group: '보조지표',
    chart: '가격은 전 저점보다 더 낮게 내려갔는데 RSI는 전 저점보다 높음 (하락 힘이 약해짐) + 당일 양봉.',
    rule: ['A = 직전 30~5봉 중 최저가 봉, A의 RSI < 35', '당일 저가 ≤ A 저가 (가격은 더 낮음)', '당일 RSI ≥ A의 RSI + 5 (RSI는 더 높음)', '당일 양봉'],
    read: ['가격은 신저가지만 떨어지는 힘(모멘텀)은 줄었다 → 반전이 가까울 수 있다는 신호.'],
    traps: ['다이버전스가 여러 번 이어지며 계속 떨어지는 경우도 있음.'],
    detect: (x, i) => !!rsiDiv(x, i) && bull(x, i),
    segments: (x, i) => { const d = rsiDiv(x, i)!; return [{ from: d.a, p1: x.l[d.a], to: i, p2: x.l[i], label: '가격 저점 ↘' }]; },
    sub: 'rsi',
  },
  {
    key: 'macd-zero', name: 'MACD 0선 상향 돌파', group: '보조지표',
    chart: 'MACD선이 0 아래에서 0 위로 올라옴 (12일 평균이 26일 평균을 넘어섬).',
    rule: ['전일 MACD ≤ 0', '당일 MACD > 0'],
    read: ['단기 평균이 중기 평균 위로 올라섬 = 추세가 상승 쪽으로 넘어간 확인 신호.'],
    traps: ['골든크로스보다 늦게 나오는 후행 신호.'],
    detect: (x, i) => x.macd[i - 1] != null && x.macd[i - 1]! <= 0 && x.macd[i]! > 0,
    sub: 'macd',
  },
  {
    key: 'ichimoku-break', name: '일목균형표 구름대 돌파', group: '보조지표',
    chart: '종가가 구름(선행스팬 A·B 사이) 위로 올라와 마감, 전환선 > 기준선.',
    rule: ['구름 = 26봉 전에 계산한 선행스팬 A(전환선·기준선 평균)·B(52일 고저 중간)', '전일 종가 ≤ 전일 구름 위쪽, 당일 종가 > 당일 구름 위쪽', '당일 전환선(9일) > 기준선(26일)'],
    read: ['구름은 지지·저항 구간. 구름 위로 올라서면 상승 국면 진입으로 봄 (국내에서 많이 쓰는 지표).'],
    traps: ['구름이 얇을 때 돌파는 쉽게 뒤집힘.'],
    detect: (x, i) => { const t0 = cloudTop(x, i - 1), t1 = cloudTop(x, i); return t0 != null && t1 != null && x.c[i - 1] <= t0 && x.c[i] > t1 && x.tenkan[i] != null && x.kijun[i] != null && x.tenkan[i]! > x.kijun[i]!; },
    overlay: ['ichimoku'],
  },
  {
    key: 'adx-trend', name: 'ADX 추세 시작', group: '보조지표',
    chart: '추세 강도(ADX)가 25를 넘어서는 날, 상승 방향(+DI)이 하락 방향(−DI)보다 큼.',
    rule: ['전일 ADX < 25, 당일 ADX ≥ 25', '당일 +DI > −DI'],
    read: ['ADX = 방향과 상관없는 추세의 세기. 25 이상이면 "추세장", +DI가 위면 상승 추세.'],
    traps: ['ADX가 25를 넘을 땐 이미 추세가 꽤 진행된 뒤인 경우가 많음.'],
    detect: (x, i) => x.adx[i - 1] != null && x.adx[i - 1]! < 25 && x.adx[i]! >= 25 && x.pdi[i]! > x.mdi[i]!,
    sub: 'adx',
  },
  {
    key: 'obv-lead', name: 'OBV 선행 신고가', group: '보조지표',
    chart: '가격은 60일 고점보다 5% 넘게 아래인데, OBV(누적 거래대금)는 60일 신고가.',
    rule: ['OBV = 오른 날 거래대금은 더하고 내린 날은 뺀 누적', '당일 OBV > 직전 60봉 OBV 최고치 (처음 넘은 날)', '당일 종가 < 직전 60봉 최고가 × 0.95'],
    read: ['가격보다 거래가 먼저 움직인다는 생각 — 조용히 사 모으는(매집) 흔적을 찾는 지표.'],
    traps: ['거래대금이 한두 번 크게 터지면 OBV가 왜곡됨.'],
    detect: (x, i) => i >= 61 && x.obv[i] > maxOf(x.obv, i - 60, i - 1) && x.obv[i - 1] <= maxOf(x.obv, i - 61, i - 2) && x.c[i] < maxOf(x.h, i - 60, i - 1) * 0.95,
    levels: (x, i) => [{ price: maxOf(x.h, i - 60, i - 1), label: '60일 고점 (가격은 아직 아래)' }],
    sub: 'obv',
  },
];

export type Touch = 'tp' | 'sl' | 'none';
export type Outcome = {
  market: string;
  date: string; // 신호일 (t일 종가)
  i: number; // 신호 봉 인덱스 (종목 시리즈 기준)
  entry: number; // t+1 시가 + 슬리피지
  adv: number;
  slip: number;
  ret: (number | null)[]; // HORIZONS 순서: t+h일 종가에 판다고 가정한 순수익률 (비용 차감), 데이터 부족이면 null
  touch: Touch | null; // ±10% 중 먼저 닿은 쪽 (20일 안 / 같은 날 둘 다면 손절 우선 / 갭은 시가), 20일 안 끝까지 못 보면 null
  mfe: number | null; // 20일 안 최대 상승폭 (체결가 대비)
  mae: number | null; // 20일 안 최대 하락폭
};

function outcomeAt(x: Ctx, i: number): Outcome | null {
  const n = x.c.length;
  const adv = x.s.avgValue20[i];
  if (adv == null || adv < SIGNAL_MIN_ADV || i + 1 >= n) return null;
  const slip = slipFor(adv);
  const entry = buyFill(x.o[i + 1], slip);
  const ret = HORIZONS.map((h) => (i + h < n ? netReturn(entry, sellFill(x.c[i + h], slip)) : null));
  let touch: Touch | null = null;
  const tp = entry * (1 + TOUCH), sl = entry * (1 - TOUCH);
  for (let j = i + 1; j <= i + TOUCH_DAYS && j < n; j++) {
    if (j > i + 1 && x.o[j] <= sl) { touch = 'sl'; break; }
    if (j > i + 1 && x.o[j] >= tp) { touch = 'tp'; break; }
    if (x.l[j] <= sl) { touch = 'sl'; break; }
    if (x.h[j] >= tp) { touch = 'tp'; break; }
    if (j === i + TOUCH_DAYS) touch = 'none';
  }
  const end = Math.min(n - 1, i + TOUCH_DAYS);
  const full = i + TOUCH_DAYS < n;
  return {
    market: x.s.market, date: x.s.bars[i].date, i, entry, adv, slip, ret, touch,
    mfe: full ? maxOf(x.h, i + 1, end) / entry - 1 : null,
    mae: full ? minOf(x.l, i + 1, end) / entry - 1 : null,
  };
}

type Study = { asOf: string; byKey: Map<string, Outcome[]>; baseline: Outcome[]; ctx: Map<string, Ctx> };
let cache: Study | null = null;
let cacheU: unknown = null; // 이 결과를 만든 universe — getUniverse()가 데이터를 다시 읽으면 객체가 바뀐다

/** 전 종목 × 전 신호의 결과 (전 종목 데이터가 바뀔 때까지 메모리에 보관). */
export function getSignalStudy(): Study {
  const { u, asOf } = getUniverse();
  if (cache && cacheU === u) return cache;
  const byKey = new Map(SIGNALS.map((sg) => [sg.key, [] as Outcome[]]));
  const baseline: Outcome[] = [];
  const ctx = new Map<string, Ctx>();
  for (const s of u.series) {
    if (s.bars.length < 30) continue;
    const x = ctxOf(s);
    ctx.set(s.market, x);
    const last = new Map<string, number>();
    for (let i = 1; i < s.bars.length; i++) {
      const out = outcomeAt(x, i);
      if (!out) continue;
      baseline.push(out);
      for (const sg of SIGNALS) {
        if ((last.get(sg.key) ?? -Infinity) > i - COOLDOWN) continue;
        if (sg.detect(x, i)) {
          byKey.get(sg.key)!.push(out);
          last.set(sg.key, i);
        }
      }
    }
  }
  for (const a of byKey.values()) a.sort((p, q) => q.date.localeCompare(p.date) || p.market.localeCompare(q.market));
  cache = { asOf, byKey, baseline, ctx };
  cacheU = u;
  return cache;
}

export type HStats = { n: number; win: number; mean: number; median: number; trim: number };
/** 보유 기간 h(HORIZONS 인덱스)의 승률·평균·중앙값·상위 1% 제외 평균. */
export function hStats(outs: Outcome[], hi: number): HStats | null {
  const r = outs.map((o) => o.ret[hi]).filter((x): x is number => x != null).sort((a, b) => a - b);
  const n = r.length;
  if (!n) return null;
  const sum = r.reduce((a, b) => a + b, 0);
  const keep = r.slice(0, n - Math.floor(n * 0.01));
  return {
    n,
    win: r.filter((x) => x > 0).length / n,
    mean: sum / n,
    median: n % 2 ? r[(n - 1) / 2] : (r[n / 2 - 1] + r[n / 2]) / 2,
    trim: keep.reduce((a, b) => a + b, 0) / keep.length,
  };
}

export type TStats = { n: number; tp: number; sl: number; none: number; mfe: number | null; mae: number | null };
export function touchStats(outs: Outcome[]): TStats | null {
  const t = outs.filter((o) => o.touch != null);
  if (!t.length) return null;
  const med = (a: number[]) => { if (!a.length) return null; const s = [...a].sort((p, q) => p - q); const k = s.length; return k % 2 ? s[(k - 1) / 2] : (s[k / 2 - 1] + s[k / 2]) / 2; };
  return {
    n: t.length,
    tp: t.filter((o) => o.touch === 'tp').length / t.length,
    sl: t.filter((o) => o.touch === 'sl').length / t.length,
    none: t.filter((o) => o.touch === 'none').length / t.length,
    mfe: med(outs.filter((o) => o.mfe != null).map((o) => o.mfe!)),
    mae: med(outs.filter((o) => o.mae != null).map((o) => o.mae!)),
  };
}

export const SIGNAL_SPLIT = '2023-01-01'; // 학습 < SPLIT ≤ 검증 (매매 기법과 같은 기준)
export type Period = { key: string; label: string; sub?: string; pick: (o: Outcome) => boolean };
export function signalPeriods(asOf: string, years: string[]): Period[] {
  const thisYear = asOf.slice(0, 4), lastYear = String(Number(thisYear) - 1);
  return [
    { key: 'all', label: '전체', pick: () => true },
    { key: 'train', label: '학습', sub: `~${Number(SIGNAL_SPLIT.slice(0, 4)) - 1}`, pick: (o) => o.date < SIGNAL_SPLIT },
    { key: 'test', label: '검증', sub: `${SIGNAL_SPLIT.slice(0, 4)}~`, pick: (o) => o.date >= SIGNAL_SPLIT },
    { key: 'recent', label: '최근 2년', sub: `${lastYear}~${thisYear}`, pick: (o) => o.date >= `${lastYear}-01-01` },
    ...years.map((y) => ({ key: y, label: y, pick: (o: Outcome) => o.date.startsWith(y) })),
  ];
}
