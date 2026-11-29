import type { Bar } from './db.mts';
import { sma } from './indicators.mts';
import { prepare } from './strategy.mts';
import { ctxOf, SIGNALS, type Ctx } from './signals.mts';

// 차트 가이드용 "시나리오 그림": 신호 모양을 설명하기 위한 이상적인 가상 캔들.
// 실제 판정 함수(signals.mts의 detect)로 신호가 실제로 뜨는지 확인한다 (scripts/test-signals.mts) → 그림 = 규칙.

export type Scenario = {
  steps: string[]; // ① ② ③ 순서 설명
  signalLabel: string; // 신호 캔들 라벨
  after?: string; // 신호 뒤 기대 흐름 라벨
};

type Seg = [n: number, to: number, wiggle?: number];

/** 결정적 의사난수 (그림이 매번 같도록). */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 구간별 목표가로 선형 이동 + 흔들림. */
function closesFrom(start: number, segs: Seg[], seed = 7): number[] {
  const r = rng(seed);
  const out: number[] = [];
  let cur = start;
  for (const [n, to, wig = 0.012] of segs) {
    for (let k = 1; k <= n; k++) {
      const base = cur + ((to - cur) * k) / n;
      out.push(base * (1 + (r() - 0.5) * 2 * wig));
    }
    cur = to;
  }
  return out;
}

function toBars(closes: number[], seed = 11, wick = 0.01): Bar[] {
  const r = rng(seed);
  return closes.map((c, i) => {
    const o = i === 0 ? c : closes[i - 1] * (1 + (r() - 0.5) * 0.004);
    const h = Math.max(o, c) * (1 + r() * wick);
    const l = Math.min(o, c) * (1 - r() * wick);
    const d = new Date(Date.UTC(2020, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
    return { date: d, open: o, high: h, low: l, close: c, volume: 1, value: 1e9 * (0.75 + r() * 0.5) };
  });
}

function setBar(bars: Bar[], i: number, b: Partial<Pick<Bar, 'open' | 'high' | 'low' | 'close' | 'value'>>) {
  const x = { ...bars[i], ...b };
  x.high = Math.max(x.high, x.open, x.close);
  x.low = Math.min(x.low, x.open, x.close);
  bars[i] = x;
  if (i + 1 < bars.length && b.close != null) bars[i + 1] = { ...bars[i + 1], open: b.close };
}


/** 캔들 하나 직접 추가. */
function add(bars: Bar[], o: number, h: number, l: number, c: number, value = 1e9) {
  bars.push({ date: `x${bars.length}`, open: o, high: Math.max(h, o, c), low: Math.min(l, o, c), close: c, volume: 1, value });
}
/** 마지막 종가에서 n봉 동안 목표가로 이어 붙이기. */
function extend(bars: Bar[], n: number, to: number, wig = 0.01, seed = 3, valueMul = 1) {
  const c0 = bars[bars.length - 1].close;
  const tb = toBars([c0, ...closesFrom(c0, [[n, to, wig]], seed)], seed).slice(1);
  bars.push(...tb.map((b) => ({ ...b, value: b.value * valueMul })));
}
const lastIdx = (bars: Bar[]) => bars.length - 1;

type Built = { bars: Bar[]; from: number; show: [number, number] }; // from = 신호를 찾기 시작할 인덱스, show = 그림에 보일 범위
type Def = Scenario & { build: () => Built };

const DEFS: Record<string, Def> = {
  'ma20-cross': {
    steps: ['한동안 가격이 20일선 아래에서 내려감', '바닥을 다진 뒤 종가가 20일선을 뚫고 위에서 마감 → 신호', '다음 날 시가 매수, 20일선 위에서 버티면 추세 전환'],
    signalLabel: '20일선 돌파 마감', after: '20일선 위 유지',
    build: () => {
      const bars = toBars(closesFrom(100, [[40, 100], [25, 84], [8, 85], [12, 97, 0.006], [12, 104]]));
      return { bars, from: 70, show: [35, bars.length - 1] };
    },
  },
  'golden-20-50': {
    steps: ['하락 구간: 20일선이 50일선 아래', '가격이 먼저 오르고 20일선이 따라 올라옴', '20일선이 50일선을 아래→위로 교차 → 신호'],
    signalLabel: '골든크로스', after: '중기 상승 전환',
    build: () => {
      const bars = toBars(closesFrom(100, [[60, 100], [30, 84], [12, 85], [30, 104], [15, 108]]));
      return { bars, from: 100, show: [55, bars.length - 1] };
    },
  },
  'golden-50-200': {
    steps: ['긴 하락으로 50일선이 200일선 아래', '반등이 길게 이어지며 50일선이 올라옴', '50일선이 200일선을 위로 교차 → 장기 추세 전환 신호'],
    signalLabel: '50/200 골든크로스', after: '장기 상승',
    build: () => {
      const bars = toBars(closesFrom(100, [[210, 100, 0.008], [60, 80], [30, 81], [90, 112], [30, 116]]));
      return { bars, from: 300, show: [190, bars.length - 1] };
    },
  },
  'ma-aligned': {
    steps: ['하락 후 회복하면서 선들이 뒤엉킨 상태', '가격이 오르며 20일선 → 50일선 → 200일선 순서로 위에서부터 정렬', '종가 > 20일 > 50일 > 200일이 처음 완성된 날 → 신호'],
    signalLabel: '정배열 완성', after: '추세 지속',
    build: () => {
      const bars = toBars(closesFrom(100, [[210, 100, 0.008], [40, 90], [20, 91], [45, 110], [15, 114]]));
      return { bars, from: 250, show: [200, bars.length - 1] };
    },
  },
  'ma20-pullback': {
    steps: ['상승 추세: 20일선이 50일선 위에서 우상향', '가격이 잠시 밀려 저가가 20일선에 닿음', '종가는 20일선 위에서 마감(지지 확인) → 신호, 20일선 이탈이 손절 기준'],
    signalLabel: '20일선 지지', after: '상승 재개',
    build: () => {
      const closes = closesFrom(100, [[60, 100, 0.006], [40, 125, 0.006], [5, 120, 0.004]]);
      const p = closes.length - 1;
      const a = sma(closes, 20)[p]!;
      const bars = toBars(closes);
      setBar(bars, p, { open: a * 1.004, low: a * 0.992, close: a * 1.012, high: a * 1.016 });
      const tail = toBars(closesFrom(bars[p].close, [[14, 134, 0.008]]), 5);
      return { bars: [...bars, ...tail.map((b, k) => ({ ...b, date: `t${k}` }))], from: p, show: [70, p + 14] };
    },
  },
  'box-breakout': {
    steps: ['하락이 멈추고 20일 동안 위아래 20% 안에서 횡보 → 박스 형성', '양봉이 박스 상단(20일 최고가)을 뚫고 위에서 마감 → 신호', '다음 날 시가 매수. 박스 상단이 지지선, 다시 박스 안으로 들어오면 실패'],
    signalLabel: '박스 상단 돌파 양봉', after: '돌파 후 상승',
    build: () => {
      const pre = closesFrom(100, [[25, 100], [15, 84]]);
      const box = Array.from({ length: 24 }, (_, k) => 86 + 3.2 * Math.sin(k * 0.75) + (k % 3) * 0.3);
      const closes = [...pre, ...box];
      const bars = toBars(closes, 11, 0.012);
      const b = closes.length;
      const top = Math.max(...bars.slice(b - 20).map((x) => x.high));
      bars.push({ ...bars[b - 1], date: 'b0', open: bars[b - 1].close, close: top * 1.055, high: top * 1.065, low: bars[b - 1].close * 0.995, value: 2.2e9 });
      const tail = toBars(closesFrom(top * 1.055, [[12, top * 1.18, 0.01]]), 3).map((x, k) => ({ ...x, date: `t${k}` }));
      return { bars: [...bars, ...tail], from: b, show: [30, b + 12] };
    },
  },
  'high60-breakout': {
    steps: ['직전 60일 동안 고점(저항)을 한 번 찍고 밀림', '다시 올라와 그 고점 부근에서 다툼', '종가가 60일 최고가를 넘어 마감 → 신고가 돌파 신호'],
    signalLabel: '60일 신고가 마감', after: '매물 없는 구간',
    build: () => {
      const bars = toBars(closesFrom(100, [[20, 100], [20, 110], [25, 95], [20, 108, 0.006], [4, 115, 0.004], [12, 124]]));
      return { bars, from: 80, show: [15, bars.length - 1] };
    },
  },
  'fib-retrace': {
    steps: ['30% 이상 상승 (상승 시작점 → 직전 고점)', '상승폭의 절반가량(0.5~0.618) 되돌림', '되돌림 구간에서 양봉 반등 → 신호. 손절 = 0.786 아래, 목표 = 직전 고점'],
    signalLabel: '되돌림 구간 반등 양봉', after: '직전 고점 재도전',
    build: () => {
      const closes = closesFrom(100, [[30, 100, 0.006], [20, 140, 0.006], [12, 121, 0.005]]);
      const bars = toBars(closes, 11, 0.008);
      const p = bars.length;
      const H = Math.max(...bars.map((x) => x.high)), L = Math.min(...bars.slice(0, 30).map((x) => x.low));
      const f50 = H - (H - L) * 0.5, f618 = H - (H - L) * 0.618;
      bars.push({ ...bars[p - 1], date: 'b0', open: f618 + (f50 - f618) * 0.3, low: f618 + (f50 - f618) * 0.05, close: f50 + 2, high: f50 + 2.6 });
      const tail = toBars(closesFrom(f50 + 2, [[14, H * 0.99, 0.008]]), 3).map((x, k) => ({ ...x, date: `t${k}` }));
      return { bars: [...bars, ...tail], from: p, show: [20, p + 14] };
    },
  },
  'volume-surge': {
    steps: ['거래가 조용한 횡보 구간', '평소(20일 평균)의 3배 넘는 거래량이 터지며 양봉 마감 → 신호', '큰 자금 유입 흔적. 다음 날부터 따라오는지 확인'],
    signalLabel: '거래량 급증 양봉', after: '추세 시작?',
    build: () => {
      const bars = toBars(closesFrom(100, [[45, 98, 0.008]]), 11, 0.008);
      const p = bars.length;
      bars.push({ ...bars[p - 1], date: 'b0', open: bars[p - 1].close, close: bars[p - 1].close * 1.07, high: bars[p - 1].close * 1.08, low: bars[p - 1].close * 0.995, value: 4.5e9 });
      const tail = toBars(closesFrom(bars[p].close, [[12, bars[p].close * 1.1, 0.012]]), 3).map((x, k) => ({ ...x, date: `t${k}`, value: x.value * 1.6 }));
      return { bars: [...bars, ...tail], from: p, show: [10, p + 12] };
    },
  },
  'long-bull': {
    steps: ['작은 캔들이 이어지는 구간', '몸통 10% 이상, 평소의 3배 넘는 큰 양봉이 고가 근처에서 마감 → 신호', '매수세가 하루 종일 우세했다는 뜻. 다음 날 갭 상승 후 밀림 주의'],
    signalLabel: '장대양봉', after: '추가 상승?',
    build: () => {
      const bars = toBars(closesFrom(100, [[40, 96, 0.006]]), 11, 0.006);
      const p = bars.length, o = bars[p - 1].close;
      bars.push({ ...bars[p - 1], date: 'b0', open: o, close: o * 1.14, high: o * 1.15, low: o * 0.995, value: 3e9 });
      const tail = toBars(closesFrom(o * 1.14, [[12, o * 1.22, 0.012]]), 3).map((x, k) => ({ ...x, date: `t${k}` }));
      return { bars: [...bars, ...tail], from: p, show: [10, p + 12] };
    },
  },
  'bull-engulfing': {
    steps: ['20일선 아래에서 하락 중', '음봉 다음 날, 그 음봉 몸통을 통째로 감싸는 양봉 → 신호', '하루 만에 파는 힘을 사는 힘이 뒤집었다는 반전 신호'],
    signalLabel: '상승 장악형', after: '반등',
    build: () => {
      const bars = toBars(closesFrom(100, [[30, 100], [18, 86]]), 11, 0.008);
      const p = bars.length;
      const c0 = bars[p - 1].close;
      bars.push({ ...bars[p - 1], date: 'b0', open: c0, close: c0 * 0.965, high: c0 * 1.003, low: c0 * 0.96 });
      bars.push({ ...bars[p - 1], date: 'b1', open: c0 * 0.962, close: c0 * 1.01, high: c0 * 1.015, low: c0 * 0.955 });
      const tail = toBars(closesFrom(c0 * 1.01, [[12, c0 * 1.08, 0.01]]), 3).map((x, k) => ({ ...x, date: `t${k}` }));
      return { bars: [...bars, ...tail], from: p + 1, show: [10, p + 13] };
    },
  },
  hammer: {
    steps: ['20일선 아래로 계속 하락', '장중 크게 밀렸다가 회복해 긴 아래꼬리 + 작은 몸통 → 신호', '저가에서 사려는 사람이 많았다는 흔적. 다음 날 양봉으로 확인하면 신뢰도 ↑'],
    signalLabel: '망치형', after: '바닥 반등?',
    build: () => {
      const bars = toBars(closesFrom(100, [[30, 100], [20, 85]]), 11, 0.006);
      const p = bars.length, c = bars[p - 1].close;
      bars.push({ ...bars[p - 1], date: 'b0', open: c * 0.995, close: c * 1.002, high: c * 1.004, low: c * 0.93 });
      const tail = toBars(closesFrom(c * 1.002, [[12, c * 1.07, 0.01]]), 3).map((x, k) => ({ ...x, date: `t${k}` }));
      return { bars: [...bars, ...tail], from: p, show: [12, p + 12] };
    },
  },
  'rsi-rebound': {
    steps: ['짧은 기간 급하게 하락 → RSI가 30 아래(과매도)', '하락이 멈추고 반등', 'RSI가 30 위로 올라온 날 → 신호'],
    signalLabel: 'RSI 30 회복', after: '반등',
    build: () => {
      const bars = toBars(closesFrom(100, [[30, 100, 0.006], [12, 76, 0.004], [3, 75, 0.003], [14, 88, 0.008]]));
      return { bars, from: 42, show: [12, bars.length - 1] };
    },
  },
  'macd-cross': {
    steps: ['하락 구간: MACD(빠른선)가 시그널선 아래, 둘 다 0 아래', '하락 속도가 줄며 MACD가 올라옴', 'MACD가 시그널선을 위로 교차(0 아래에서) → 신호'],
    signalLabel: 'MACD 골든크로스', after: '모멘텀 전환',
    build: () => {
      const bars = toBars(closesFrom(100, [[40, 100, 0.006], [25, 80, 0.006], [8, 79, 0.004], [16, 92, 0.008]]));
      return { bars, from: 60, show: [25, bars.length - 1] };
    },
  },
  'bb-lower': {
    steps: ['볼린저밴드 = 20일선 ± 2×표준편차', '급락으로 종가가 하단밴드 밖으로 나감', '다음 날 종가가 다시 밴드 안으로 복귀 → 신호 (평균으로 되돌아오려는 성질)'],
    signalLabel: '하단밴드 복귀', after: '20일선 쪽으로',
    build: () => {
      const bars = toBars(closesFrom(100, [[40, 100, 0.008]]), 11, 0.006);
      const p = bars.length, c = bars[p - 1].close;
      bars.push({ ...bars[p - 1], date: 'b0', open: c, close: c * 0.93, high: c * 1.002, low: c * 0.925 });
      bars.push({ ...bars[p - 1], date: 'b1', open: c * 0.935, close: c * 0.975, high: c * 0.98, low: c * 0.93 });
      const tail = toBars(closesFrom(c * 0.975, [[12, c * 1.0, 0.006]]), 3).map((x, k) => ({ ...x, date: `t${k}` }));
      return { bars: [...bars, ...tail], from: p + 1, show: [15, p + 13] };
    },
  },
  'bb-squeeze': {
    steps: ['변동성이 큰 구간 뒤', '가격이 조용해지며 밴드 폭이 6개월 중 가장 좁아짐(수축)', '종가가 상단밴드를 뚫고 마감 → 신호 (조용하다가 위로 터지는 첫날)'],
    signalLabel: '수축 후 상단 돌파', after: '변동성 확대',
    build: () => {
      const bars = toBars(closesFrom(100, [[80, 100, 0.035], [30, 100, 0.01], [30, 100, 0.002]]), 11, 0.003);
      const p = bars.length, c = bars[p - 1].close;
      bars.push({ ...bars[p - 1], date: 'b0', open: c, close: c * 1.05, high: c * 1.06, low: c * 0.998 });
      const tail = toBars(closesFrom(c * 1.05, [[12, c * 1.12, 0.012]]), 3).map((x, k) => ({ ...x, date: `t${k}` }));
      return { bars: [...bars, ...tail], from: p, show: [95, p + 12] };
    },
  },
  'ma5-20-cross': {
    steps: ['하락 구간: 5일선이 20일선 아래', '하락이 멈추고 가격이 돌아서면 빠른 5일선이 먼저 꺾여 올라옴', '5일선이 20일선을 위로 교차 → 단기 추세 전환 신호'],
    signalLabel: '5/20 골든크로스', after: '단기 상승',
    build: () => {
      const bars = toBars(closesFrom(100, [[40, 100], [20, 88], [6, 88.5, 0.004], [14, 98]]));
      return { bars, from: 62, show: [30, bars.length - 1] };
    },
  },
  'ma200-cross': {
    steps: ['긴 하락으로 가격이 200일선 아래 (약세장)', '바닥을 다지고 회복', '종가가 200일선 위로 올라와 마감 → 장기 추세 회복 신호'],
    signalLabel: '200일선 돌파', after: '강세장 진입?',
    build: () => {
      const bars = toBars(closesFrom(100, [[210, 100, 0.008], [50, 82], [20, 83], [35, 104]]));
      return { bars, from: 275, show: [200, bars.length - 1] };
    },
  },
  'disparity-rebound': {
    steps: ['짧은 기간 급락 → 종가가 20일선보다 15% 넘게 아래 (이격도 85 이하)', '급락이 멈춘 날 양봉이 전일 고가를 넘어 마감 → 신호', '평균(20일선) 쪽으로 되돌아가는 반등을 노림'],
    signalLabel: '과매도 반등 양봉', after: '20일선 쪽으로',
    build: () => {
      const bars = toBars(closesFrom(100, [[30, 100, 0.006], [8, 80, 0.003]]), 11, 0.006);
      const c = bars[lastIdx(bars)].close;
      add(bars, c * 1.002, c * 1.06, c * 0.995, c * 1.05);
      const at = lastIdx(bars);
      extend(bars, 12, c * 1.12, 0.008);
      return { bars, from: at, show: [12, bars.length - 1] };
    },
  },
  'double-bottom': {
    steps: ['하락 후 첫 번째 바닥', '반등했다가(그 고점 = 넥라인) 다시 비슷한 가격까지 밀려 두 번째 바닥 → W 모양', '종가가 넥라인을 뚫고 마감 → 반전 확인 신호'],
    signalLabel: '넥라인 돌파', after: '목표 = 넥라인 + W 높이',
    build: () => {
      const bars = toBars(closesFrom(100, [[15, 100, 0.006], [15, 80, 0.005], [8, 90, 0.005], [8, 80.5, 0.005], [6, 88, 0.004]]), 11, 0.006);
      const c = bars[lastIdx(bars)].close;
      add(bars, c, 95, c * 0.995, 94.5, 2e9);
      const at = lastIdx(bars);
      extend(bars, 12, 104, 0.008);
      return { bars, from: at, show: [8, bars.length - 1] };
    },
  },
  'triangle-breakout': {
    steps: ['위아래로 크게 흔들리던 가격이', '고점은 낮아지고 저점은 높아지며 폭이 좁아짐 (삼각형)', '수렴 상단을 위로 뚫고 마감 → 신호'],
    signalLabel: '수렴 상단 돌파', after: '한쪽으로 터짐',
    build: () => {
      const pre = closesFrom(100, [[25, 100, 0.005]]);
      const osc = Array.from({ length: 30 }, (_, k) => 100 + (9.5 - k * 0.3) * Math.sin(k * 0.95));
      const bars = toBars([...pre, ...osc], 11, 0.006);
      const top = Math.max(...bars.slice(bars.length - 15).map((b) => b.high));
      add(bars, bars[lastIdx(bars)].close, top * 1.045, bars[lastIdx(bars)].close * 0.995, top * 1.035, 2e9);
      const at = lastIdx(bars);
      extend(bars, 12, top * 1.15, 0.008);
      return { bars, from: at, show: [18, bars.length - 1] };
    },
  },
  'bull-flag': {
    steps: ['짧은 기간 30% 넘게 급등 → 깃대', '좁은 범위에서 며칠 쉬어감 → 깃발', '깃발 위쪽을 뚫고 마감 → 상승 재개 신호'],
    signalLabel: '깃발 상단 돌파', after: '추세 지속',
    build: () => {
      const bars = toBars(closesFrom(100, [[25, 100, 0.006]]), 11, 0.006);
      for (const c of [103, 108, 113, 118, 123, 128, 132, 135]) add(bars, bars[lastIdx(bars)].close, c * 1.006, bars[lastIdx(bars)].close * 0.996, c, 1.8e9);
      for (const c of [133, 131, 132, 130, 131.5]) add(bars, bars[lastIdx(bars)].close, Math.max(c, bars[lastIdx(bars)].close) * 1.004, Math.min(c, bars[lastIdx(bars)].close) * 0.995, c, 0.8e9);
      add(bars, 131.5, 139, 131, 138.5, 2e9);
      const at = lastIdx(bars);
      extend(bars, 12, 160, 0.008);
      return { bars, from: at, show: [12, bars.length - 1] };
    },
  },
  'gap-up': {
    steps: ['평범하게 움직이던 가격', '시가가 전일 고가보다 크게 위에서 시작(갭)하고, 장중에도 갭을 메우지 않음', '양봉 마감 → 신호. 메우지 않은 갭은 아래 지지 구간'],
    signalLabel: '갭 상승 양봉', after: '갭이 지지',
    build: () => {
      const bars = toBars(closesFrom(100, [[30, 100, 0.008]]), 11, 0.006);
      const ph = bars[lastIdx(bars)].high;
      add(bars, ph * 1.04, ph * 1.08, ph * 1.03, ph * 1.075, 2.5e9);
      const at = lastIdx(bars);
      extend(bars, 12, ph * 1.14, 0.008);
      return { bars, from: at, show: [8, bars.length - 1] };
    },
  },
  'support-bounce': {
    steps: ['두세 달 전 바닥(전저점)을 찍고 반등', '다시 내려와 전저점 근처에 닿음', '전저점 위에서 양봉 반등 → 지지 확인 신호. 전저점이 깨지면 손절'],
    signalLabel: '전저점 지지 양봉', after: '반등',
    build: () => {
      const bars = toBars(closesFrom(90, [[10, 90, 0.006], [10, 80, 0.004], [20, 100, 0.006], [30, 82, 0.005]]), 11, 0.006);
      add(bars, 81.6, 84.6, 80.4, 84.3);
      const at = lastIdx(bars);
      extend(bars, 12, 92, 0.008);
      return { bars, from: at, show: [5, bars.length - 1] };
    },
  },
  'high52-breakout': {
    steps: ['1년 안에 한 번 고점을 찍고 밀림', '다시 올라와 그 고점 부근까지 회복', '종가가 1년 최고가를 넘어 마감 → 52주 신고가 신호'],
    signalLabel: '52주 신고가', after: '위에 매물 없음',
    build: () => {
      const bars = toBars(closesFrom(100, [[100, 100, 0.01], [80, 140, 0.01], [100, 110, 0.01], [60, 135, 0.008], [25, 138, 0.005], [6, 150, 0.004], [10, 158]]));
      return { bars, from: 366, show: [140, bars.length - 1] };
    },
  },
  'three-soldiers': {
    steps: ['20일선 아래로 하락', '양봉 3개가 연달아, 매일 전날 몸통 안에서 시작해 더 높게 마감', '세 번째 양봉 마감 → 신호 (강한 반전)'],
    signalLabel: '적삼병', after: '반전',
    build: () => {
      const bars = toBars(closesFrom(100, [[30, 100, 0.006], [15, 85, 0.004]]), 11, 0.006);
      add(bars, 85.2, 87.8, 84.9, 87.5);
      add(bars, 86.5, 90.1, 86.2, 89.8);
      add(bars, 88.8, 92.5, 88.5, 92.2);
      const at = lastIdx(bars);
      extend(bars, 12, 98, 0.008);
      return { bars, from: at, show: [12, bars.length - 1] };
    },
  },
  'morning-star': {
    steps: ['하락 중 긴 음봉', '아래에서 작은 캔들(별) — 망설임', '긴 양봉이 첫 음봉 몸통 절반 위로 회복 → 신호'],
    signalLabel: '샛별형', after: '바닥 반전',
    build: () => {
      const bars = toBars(closesFrom(100, [[30, 100, 0.006], [12, 90, 0.004]]), 11, 0.006);
      add(bars, 90, 90.3, 85.7, 86);
      add(bars, 85.6, 86.3, 85, 85.9);
      add(bars, 86.2, 89.8, 86, 89.5);
      const at = lastIdx(bars);
      extend(bars, 12, 96, 0.008);
      return { bars, from: at, show: [12, bars.length - 1] };
    },
  },
  'bull-harami': {
    steps: ['하락 중 긴 음봉', '다음 날 작은 양봉이 그 음봉 몸통 안에 쏙 들어감 → 신호', '하락 힘이 갑자기 줄었다는 뜻. 다음 날 확인 필요'],
    signalLabel: '상승 잉태형', after: '반등?',
    build: () => {
      const bars = toBars(closesFrom(100, [[30, 100, 0.006], [12, 90, 0.004]]), 11, 0.006);
      add(bars, 90, 90.3, 85.7, 86);
      add(bars, 86.6, 88.9, 86.3, 88.5);
      const at = lastIdx(bars);
      extend(bars, 12, 94, 0.008);
      return { bars, from: at, show: [12, bars.length - 1] };
    },
  },
  'stoch-cross': {
    steps: ['꾸준한 하락 → 스토캐스틱이 20 아래 (과매도)', '하락이 멈추며 %K(빠른선)가 고개를 듦', '%K가 %D를 위로 교차(20 아래에서) → 신호'],
    signalLabel: '과매도 교차', after: '반등',
    build: () => {
      const bars = toBars(closesFrom(100, [[30, 100, 0.006], [15, 82, 0.004], [3, 81.5, 0.003], [12, 90]]));
      return { bars, from: 44, show: [15, bars.length - 1] };
    },
  },
  'rsi-divergence': {
    steps: ['급락으로 첫 저점 A — RSI도 아주 낮음', '반등 후 천천히 다시 내려와 A보다 낮은 저점 (가격 ↘)', '그런데 RSI는 A 때보다 높음 (RSI ↗) + 양봉 → 하락 힘이 약해졌다는 신호'],
    signalLabel: '다이버전스 양봉', after: '반전?',
    build: () => {
      const bars = toBars(closesFrom(100, [[25, 100, 0.005], [8, 82, 0.003], [6, 88, 0.004], [10, 81.3, 0.003]]), 11, 0.005);
      add(bars, 81.2, 82.8, 79.6, 82.5);
      const at = lastIdx(bars);
      extend(bars, 12, 90, 0.008);
      return { bars, from: at, show: [12, bars.length - 1] };
    },
  },
  'macd-zero': {
    steps: ['하락 구간: MACD가 0 아래', '반등하며 MACD가 시그널선을 넘고 계속 올라옴', 'MACD가 0선을 넘는 날 → 상승 추세 확인 신호'],
    signalLabel: 'MACD 0선 돌파', after: '추세 확인',
    build: () => {
      const bars = toBars(closesFrom(100, [[40, 100, 0.006], [20, 85, 0.005], [10, 86, 0.004], [25, 102, 0.006]]));
      return { bars, from: 72, show: [30, bars.length - 1] };
    },
  },
  'ichimoku-break': {
    steps: ['하락 구간: 가격이 구름(선행스팬 A·B 사이) 아래', '반등하며 전환선이 기준선 위로', '종가가 구름 위로 올라와 마감 → 상승 국면 진입 신호'],
    signalLabel: '구름대 돌파', after: '구름이 지지',
    build: () => {
      const bars = toBars(closesFrom(100, [[60, 100, 0.008], [30, 85, 0.005], [15, 86, 0.005], [25, 102, 0.006]]));
      return { bars, from: 100, show: [55, bars.length - 1] };
    },
  },
  'adx-trend': {
    steps: ['방향 없이 오르내리는 횡보 → ADX 낮음 (추세 없음)', '한 방향(위)으로 꾸준히 오르기 시작 → +DI가 −DI 위', 'ADX가 25를 넘는 날 → "상승 추세 시작" 신호'],
    signalLabel: 'ADX 25 돌파', after: '추세장',
    build: () => {
      const bars = toBars(closesFrom(100, [[60, 100, 0.012], [30, 130, 0.004]]));
      return { bars, from: 60, show: [25, bars.length - 1] };
    },
  },
  'obv-lead': {
    steps: ['상승 후 밀려서 가격은 횡보', '오르는 날 거래가 많고 내리는 날 거래가 적음 → OBV(누적 거래대금)는 계속 상승 (매집 흔적)', '가격은 아직 고점 아래인데 OBV가 먼저 60일 신고가 → 신호'],
    signalLabel: 'OBV 신고가', after: '가격이 따라오나?',
    build: () => {
      const bars = toBars(closesFrom(100, [[30, 110, 0.004], [30, 95, 0.004]]), 11, 0.006);
      for (let k = 0; k < 36; k++) {
        const c0 = bars[lastIdx(bars)].close, up = k % 2 === 0;
        const c = up ? c0 * 1.012 : c0 * 0.99;
        add(bars, c0, Math.max(c0, c) * 1.004, Math.min(c0, c) * 0.996, c, up ? 3e9 : 0.6e9);
      }
      extend(bars, 12, 112, 0.008, 3, 1.5);
      return { bars, from: 62, show: [15, bars.length - 1] };
    },
  },
};

export type BuiltScenario = Scenario & { ctx: Ctx; signalAt: number | null; show: [number, number] };

/** 시나리오를 만들고, 실제 판정 함수로 신호 위치를 찾는다 (from 이후 첫 신호). */
export function buildScenario(key: string): BuiltScenario | null {
  const def = DEFS[key];
  const sg = SIGNALS.find((s) => s.key === key);
  if (!def || !sg) return null;
  const { bars, from, show } = def.build();
  const fixed = bars.map((b, i) => ({ ...b, date: new Date(Date.UTC(2020, 0, 1) + i * 86_400_000).toISOString().slice(0, 10) }));
  const ctx = ctxOf(prepare(key, fixed));
  let signalAt: number | null = null;
  for (let i = Math.max(1, from); i < fixed.length; i++) if (sg.detect(ctx, i)) { signalAt = i; break; }
  return { steps: def.steps, signalLabel: def.signalLabel, after: def.after, ctx, signalAt, show: [Math.max(0, show[0]), Math.min(fixed.length - 1, show[1])] };
}

export const SCENARIO_KEYS = Object.keys(DEFS);
