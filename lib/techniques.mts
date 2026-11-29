import { openDb } from './db.mts';
import { loadUniverse } from './sim.mts';
import { simulate, VARIANT_PARAMS, type Trade, type Variant } from './strategy.mts';
import { simulateAccum, simulateBreakout, type AccumParams } from './accum.mts';
import { breakoutSignalArray, simulateExit, BO_TPSL, BO_TIGHT, type ExitSpec } from './exits.mts';
import type { PaperVariant } from './paper.mts';

// 매매 기법 등록부 — 매매 히스토리(/history)와 거래 상세(/trade)가 기법별 거래·규칙·설명을 여기서 가져온다.
// 파라미터는 각 검증 스크립트에서 선택된 값 그대로. 상태는 VALIDATION.md 시도 기록과 일치시킨다.
export const SPLIT = '2023-01-01'; // 학습 < SPLIT ≤ 검증

export type TechniqueStatus = 'live' | 'passed' | 'failed' | 'hypothesis';
export const STATUS_LABEL: Record<TechniqueStatus, string> = {
  live: '실시간 가상매매 중',
  passed: '검증 통과',
  failed: '검증 불통과',
  hypothesis: '가설 · 실시간 검증 중',
};

export type Technique = {
  key: string;
  group: string;
  name: string;
  status: TechniqueStatus;
  rule: string[];
  verdict: string;
  run: (u: ReturnType<typeof loadUniverse>) => (Trade & { excess?: number })[];
  how: How; // 거래 상세(lib/explain.mts)가 진입·청산 이유를 설명할 때 쓰는 규칙 정의 — run과 같은 값
};

export type How = {
  entry: { kind: 'trend'; variant: Variant } | { kind: 'accum'; p: { volMult: number; flatRange: number } } | { kind: 'breakout'; p: { volMult: number; flatRange: number } };
  exit: { kind: 'sma20' } | ExitSpec;
};

/** 실시간 가상매매 변형 → 매매 기법 키. */
export const PAPER_TECHNIQUE: Record<PaperVariant, string> = { regime: 'trend-regime', noregime: 'trend-noregime', ext10: 'trend-ext10', 'bo-tpsl': 'breakout-tpsl', 'bo-tight': 'breakout-tight' };

const trend = (v: Variant) => (u: ReturnType<typeof loadUniverse>) =>
  u.series.flatMap((s) => simulate(s, u.bull, u.btcOpen, u.btcLast, v, VARIANT_PARAMS[v]));
const accum = (p: AccumParams) => (u: ReturnType<typeof loadUniverse>) => u.series.flatMap((s) => simulateAccum(s, u.btcOpen, u.btcLast, p));
const breakout = (p: AccumParams) => (u: ReturnType<typeof loadUniverse>) => u.series.flatMap((s) => simulateBreakout(s, u.btcOpen, u.btcLast, p));

const TREND_RULE = ['살 때: 종가가 20일선 위에 있고 20일선도 50일선 위(정배열 = 상승 추세)일 때. 최근 20일 하루 평균 거래대금 10억 이상인 코인만', '팔 때: 종가가 20일선 아래로 내려가면', '체결: 신호 다음 날 시가 · 사고파는 비용 합계 약 0.3%'];
const ACCUM_RULE = ['준비 신호(셋업 = 매집 추정): 최근 20일 종가가 R 범위 안에서 옆으로 가던(횡보) 중에 거래량이 평소(60일 중앙값)의 K배 이상 터진 날. 그날 등락 ±10% 이내, 20일 평균 거래대금 5억 이상 (2026-11-28 1억→5억)'];

export const TECHNIQUES: Technique[] = [
  {
    key: 'trend-regime',
    group: '추세추종',
    name: '20일선 추세 · BTC 280일선 위만',
    status: 'live',
    rule: [...TREND_RULE, 'BTC 조건: 비트코인 종가가 280일선(약 40주 평균) 아래면 새로 사지 않음 — 시장 전체 하락기엔 쉼'],
    verdict: '(2026-11-28 비용 현실화: 거래대금별 슬리피지 0.1~0.5% 후) 2023~2026 승률 23.0%, 상위 1% 제외 −0.59%, BTC 대비 −0.92% → 최근 4년 엣지 없음. 비교 기준으로 실시간 운영 중.',
    run: trend('regime'),
    how: { entry: { kind: 'trend', variant: 'regime' }, exit: { kind: 'sma20' } },
  },
  {
    key: 'trend-noregime',
    group: '추세추종',
    name: '20일선 추세 · BTC 무관',
    status: 'live',
    rule: TREND_RULE,
    verdict: 'BTC 280일선 조건을 건 버전보다 전체 기대수익 낮음. BTC 조건이 도움이 되는지 비교용으로 실시간 운영 중.',
    run: trend('noregime'),
    how: { entry: { kind: 'trend', variant: 'noregime' }, exit: { kind: 'sma20' } },
  },
  {
    key: 'trend-ext10',
    group: '추세추종',
    name: '20일선 추세 · 20일선보다 10%↑만',
    status: 'hypothesis',
    rule: [...TREND_RULE, '추가: 종가가 20일선보다 10% 이상 위에서 끝난 날만 삼 (종가 ≥ 20일선 × 1.10)', 'BTC 조건: 비트코인 종가가 280일선(약 40주 평균) 아래면 새로 사지 않음 — 시장 전체 하락기엔 쉼'],
    verdict: '과거 데이터에서 찾은 관찰이라 과거 수치는 판단 근거 아님. 실시간 데이터로만 판정.',
    run: trend('ext10'),
    how: { entry: { kind: 'trend', variant: 'ext10' }, exit: { kind: 'sma20' } },
  },
  {
    key: 'accum',
    group: '매집',
    name: '매집 신호 (K5 · 횡보≤10% · 고점−20%)',
    status: 'failed',
    rule: [...ACCUM_RULE, '살 때: 준비 신호 다음 날 시가', '팔 때: 산 뒤 가장 높았던 종가보다 20% 내려가면'],
    verdict: '(2026-11-28 비용 현실화: 거래대금별 슬리피지 0.1~0.5% 후) 거래대금 하한 1억→5억 후 2023~2026 승률 34.5%, 상위 1% 제외 +2.47%, BTC 대비 −6.12% → 여전히 기준 미달(BTC 대비). 2025·2026 마이너스.',
    run: accum({ volMult: 5, flatRange: 0.1, trail: 0.2 }),
    how: { entry: { kind: 'accum', p: { volMult: 5, flatRange: 0.1 } }, exit: { kind: 'trail', trail: 0.2 } },
  },
  {
    key: 'breakout',
    group: '매집',
    name: '매집 후 돌파 (K5 · 횡보≤20% · 고점−10%, 근소)',
    status: 'failed',
    rule: [...ACCUM_RULE, '살 때: 준비 신호 후 20일 안에 종가가 박스 윗변(20일 최고가)을 넘으면(돌파) 다음 날 시가. 박스 아랫변 아래로 내려가면 대기 취소', '팔 때: 산 뒤 가장 높았던 종가보다 10% 내려가면'],
    verdict: '(2026-11-28 비용 현실화: 거래대금별 슬리피지 0.1~0.5% 후) 2023~2026 승률 33.4%, 상위 1% 제외 +0.88%, BTC 대비 −0.11% → 기준 미달로 바뀜 (현실화 전 +0.31%로 근소 통과였음). 2025·2026 마이너스.',
    run: breakout({ volMult: 5, flatRange: 0.2, trail: 0.1 }),
    how: { entry: { kind: 'breakout', p: { volMult: 5, flatRange: 0.2 } }, exit: { kind: 'trail', trail: 0.1 } },
  },
  {
    key: 'breakout-tpsl',
    group: '매집',
    name: '돌파 + 익절10/손절20 (장중)',
    status: 'live',
    rule: [
      ...ACCUM_RULE,
      '살 때: 준비 신호 후 20일 안에 종가가 박스 윗변(20일 최고가)을 넘으면(돌파) 다음 날 시가',
      '팔 때: 하루 중 +10%에 닿으면 이익 실현(익절, 미리 걸어 둔 주문) / −20%에 닿으면 손절(실시간 감시), 30일 지나면 다음 날 시가에 정리',
      '계산 가정: 일봉만으로는 하루 중 순서를 몰라서 같은 날 둘 다 닿으면 손절로 침. 시가부터 이미 손절가 아래·익절가 위로 시작하면(갭) 시가에 팔림',
    ],
    verdict: '(2026-11-28 비용 현실화: 거래대금별 슬리피지 0.1~0.5% 후) 2023~2026 승률 69.8%, 상위 1% 제외 +1.10%, BTC 대비 −0.74% → 승률 기준 통과. 평균 이익 +9.2% / 손실 −17.5% → 손익분기 승률 약 65.5%, 여유 4%p. 2025 승률 64.7%(−0.46%), 2026 59.1%(−2.27%)로 최근 악화. 2026-11-28부터 실시간 가상매매 + 실시간 감시(모의) 중.',
    run: (u) =>
      u.series.flatMap((s) =>
        simulateExit(s, breakoutSignalArray(s, BO_TPSL.signal), BO_TPSL.exit, u.btcOpen, u.btcLast),
      ),
    how: { entry: { kind: 'breakout', p: BO_TPSL.signal }, exit: BO_TPSL.exit },
  },
  {
    key: 'breakout-tight',
    group: '매집',
    name: '박스돌파 + 익절20/손절5 (장중, 촘촘한 손절)',
    status: 'hypothesis',
    rule: [
      '준비 신호: 최근 20일 종가가 10% 범위 안에서 옆으로 가는 중(횡보, 박스권). 거래량 조건 없음, 20일 평균 거래대금 5억 이상',
      '살 때: 준비 신호 후 20일 안에 종가가 박스 윗변(20일 최고가)을 넘으면(돌파) 다음 날 시가. 박스 아랫변 아래로 내려가면 대기 취소',
      '팔 때: 하루 중 +20%에 닿으면 이익 실현(익절) / −5%에 닿으면 손절, 30일 지나면 다음 날 시가에 정리',
      '계산 가정: 일봉만으로는 하루 중 순서를 몰라서 같은 날 둘 다 닿으면 손절로 침. 시가부터 이미 손절가 아래·익절가 위로 시작하면(갭) 시가에 팔림',
    ],
    verdict: '(2026-11-29) 손절 −3~−10% × 익절 +5~+30% 80개 조합에서 고른 값이라 과거 수치는 판단 근거 아님. 참고: 2023~2026 승률 34.3%, 거래당 +2.4% (평균 이익 +17.8% / 손실 −5.6%). 2025 +2.6%, 2026 승률 17.8%·거래당 −1.6%. 승률은 낮고 큰 손실을 막는 방식. 2026-11-29부터 실시간 가상매매로만 판정.',
    run: (u) =>
      u.series.flatMap((s) =>
        simulateExit(s, breakoutSignalArray(s, BO_TIGHT.signal), BO_TIGHT.exit, u.btcOpen, u.btcLast),
      ),
    how: { entry: { kind: 'breakout', p: BO_TIGHT.signal }, exit: BO_TIGHT.exit },
  },
];

// 요청마다 전 종목 재계산은 무거우므로, 데이터 기준일이 바뀔 때까지 결과를 메모리에 보관한다.
// 키 = collect가 전 종목 수집을 마칠 때 남기는 data_version (종목별 커밋 도중의 부분 데이터를 캐시하지 않게).
// data_version이 아직 없는 DB(새 collect 전)는 MAX(rowid)로 대신한다. 둘 다 인덱스 조회라 요청마다 싸다.
let cache: { asOf: string; version: string; u: ReturnType<typeof loadUniverse>; trades: Map<string, (Trade & { excess?: number })[]>; names: Map<string, string> } | null = null;

function ensure() {
  const db = openDb();
  try {
    const dv = (db.prepare("SELECT value FROM paper_meta WHERE key = 'data_version'").get() as { value: string } | undefined)?.value;
    const version = dv ?? `rowid:${(db.prepare('SELECT MAX(rowid) AS v FROM candles').get() as { v: number | null }).v}`;
    if (!cache || cache.version !== version) {
      const asOf = (db.prepare('SELECT MAX(date) AS d FROM candles').get() as { d: string }).d;
      const names = new Map((db.prepare('SELECT market, korean_name FROM markets').all() as { market: string; korean_name: string }[]).map((r) => [r.market, r.korean_name]));
      cache = { asOf, version, u: loadUniverse(), trades: new Map(), names };
    }
  } finally {
    db.close();
  }
  return cache!;
}

/** 전 종목 데이터(기준일 캐시). 거래 상세 설명용. */
export function getUniverse() {
  const c = ensure();
  return { u: c.u, asOf: c.asOf, names: c.names };
}

export function getTechniqueTrades(key: string) {
  const t = TECHNIQUES.find((x) => x.key === key);
  if (!t) return null;
  const c = ensure();
  if (!c.trades.has(key)) c.trades.set(key, t.run(c.u).sort((a, b) => b.entryDate.localeCompare(a.entryDate) || a.market.localeCompare(b.market)));
  return { technique: t, trades: c.trades.get(key)!, asOf: c.asOf, names: c.names };
}
