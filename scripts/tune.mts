import { loadUniverse } from '../lib/sim.mts';
import { simulate, summarize, BASE_PARAMS, type Params, type Stats, type Trade } from '../lib/strategy.mts';

// 승률 개선 후보 검증 (2026-11-28). 실행 전에 확정한 설계:
//   학습 = 2017~2022 진입 거래, 검증 = 2023~2026 진입 거래. 국면 필터 켬(regime) 기준.
//   후보 16개 = 진입 최소 이격 4 × 청산 규칙 4.
//   선택 기준 = 학습 구간 "상위 1% 제외 기대수익" 최대인 조합 1개. 검증 구간은 선택에 쓰지 않는다.
const SPLIT = '2023-01-01';
const ENTRY = [0, 0.03, 0.05, 0.1];
const EXIT: { label: string; exitBuffer: number; exitConfirm: number }[] = [
  { label: '현재(하회)', exitBuffer: 0, exitConfirm: 1 },
  { label: '−3% 하회', exitBuffer: 0.03, exitConfirm: 1 },
  { label: '−5% 하회', exitBuffer: 0.05, exitConfirm: 1 },
  { label: '2일 연속', exitBuffer: 0, exitConfirm: 2 },
];

const u = loadUniverse();
const t0 = Date.now();
type Row = { name: string; p: Params; train: Stats; test: Stats; testTrades: Trade[] };
const rows: Row[] = [];
for (const minExt of ENTRY) {
  for (const ex of EXIT) {
    const p: Params = { minExt, exitBuffer: ex.exitBuffer, exitConfirm: ex.exitConfirm };
    const trades = u.series.flatMap((s) => simulate(s, u.bull, u.btcOpen, u.btcLast, 'regime', p));
    const train = summarize(trades.filter((t) => t.entryDate < SPLIT))!;
    const testTrades = trades.filter((t) => t.entryDate >= SPLIT);
    rows.push({ name: `진입 ≥${minExt * 100}% · 청산 ${ex.label}`, p, train, test: summarize(testTrades)!, testTrades });
  }
}

const isBase = (r: Row) => r.p.minExt === BASE_PARAMS.minExt && r.p.exitBuffer === BASE_PARAMS.exitBuffer && r.p.exitConfirm === BASE_PARAMS.exitConfirm;
const chosen = rows.reduce((a, b) => (b.train.expectancyTrim > a.train.expectancyTrim ? b : a));
const base = rows.find(isBase)!;

const pc = (x: number | null) => (x == null ? '—' : `${(x * 100).toFixed(2)}%`);
const cols = (s: Stats) => ({ 거래: s.n, 승률: pc(s.winRate), 기대: pc(s.expectancy), 상위1퍼제외: pc(s.expectancyTrim), 중앙값: pc(s.median), BTC대비: pc(s.excessVsBtc) });
const mark = (r: Row) => (r === chosen ? ' ◀ 선택' : '') + (isBase(r) ? ' (현재)' : '');

console.log(`\n후보 ${rows.length}개 · 학습 < ${SPLIT} ≤ 검증 · 국면 필터 켬 · (${Date.now() - t0}ms)`);
console.log('\n[학습 구간 2017~2022] — 선택은 여기서만');
console.table(Object.fromEntries(rows.map((r) => [r.name + mark(r), cols(r.train)])));
console.log('\n[검증 구간 2023~2026] — 참고용 전체 (선택에 사용 안 함)');
console.table(Object.fromEntries(rows.map((r) => [r.name + mark(r), cols(r.test)])));

console.log(`\n선택: ${chosen.name}`);
console.log('검증 구간 연도별 · 선택 vs 현재');
const years = [...new Set(base.testTrades.map((t) => t.entryDate.slice(0, 4)))].sort();
console.table(
  Object.fromEntries(
    years.flatMap((y) => {
      const c = summarize(chosen.testTrades.filter((t) => t.entryDate.startsWith(y)));
      const b = summarize(base.testTrades.filter((t) => t.entryDate.startsWith(y)));
      return [
        [`${y} 선택`, c && cols(c)],
        [`${y} 현재`, b && cols(b)],
      ];
    }),
  ),
);
const better = (k: keyof Stats) => (chosen.test[k] as number) > (base.test[k] as number);
console.log(
  `판정(검증 구간, 선택 vs 현재): 승률 ${better('winRate') ? '↑' : '↓'} · 기대수익 ${better('expectancy') ? '↑' : '↓'} · ` +
    `상위1%제외 ${better('expectancyTrim') ? '↑' : '↓'} · 중앙값 ${better('median') ? '↑' : '↓'} · BTC대비 ${better('excessVsBtc') ? '↑' : '↓'}`,
);
