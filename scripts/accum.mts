import { loadUniverse } from '../lib/sim.mts';
import { summarize, type Stats } from '../lib/strategy.mts';
import { simulateAccum, ACCUM_FIXED, type AccumParams, type AccumTrade } from '../lib/accum.mts';

// 매집 패턴 전략 검증 (2026-11-28). 실행 전에 확정한 설계:
//   후보 12개 = 거래량 배수 K {3,5} × 횡보 폭 R {10%,20%} × 고점 대비 청산 T {10,15,20%}.
//   학습 < 2023-01-01 ≤ 검증. 선택 = 학습 "상위 1% 제외 기대수익" 최대 1개.
//   판정 = 검증 구간 상위 1% 제외 기대수익 > 0 그리고 BTC 대비 > 0. 승률은 함께 보고.
const SPLIT = '2023-01-01';
const u = loadUniverse();
const t0 = Date.now();

const grid: AccumParams[] = [];
for (const volMult of [3, 5]) for (const flatRange of [0.1, 0.2]) for (const trail of [0.1, 0.15, 0.2]) grid.push({ volMult, flatRange, trail });
const name = (p: AccumParams) => `K${p.volMult} · 횡보≤${p.flatRange * 100}% · 고점−${p.trail * 100}%`;

const rows = grid.map((p) => {
  const trades = u.series.flatMap((s) => simulateAccum(s, u.btcOpen, u.btcLast, p));
  return { p, trades, train: summarize(trades.filter((t) => t.entryDate < SPLIT)), test: summarize(trades.filter((t) => t.entryDate >= SPLIT)) };
});

const pc = (x: number | null | undefined) => (x == null ? '—' : `${(x * 100).toFixed(2)}%`);
const cols = (s: Stats | null) =>
  s && { 거래: s.n, 승률: pc(s.winRate), 기대: pc(s.expectancy), 상위1퍼제외: pc(s.expectancyTrim), 중앙값: pc(s.median), BTC대비: pc(s.excessVsBtc), 보유일: s.avgDays.toFixed(1) };
const chosen = rows.filter((r) => r.train).reduce((a, b) => (b.train!.expectancyTrim > a.train!.expectancyTrim ? b : a));
const mark = (r: (typeof rows)[number]) => (r === chosen ? ' ◀ 선택' : '');

console.log(`\n매집 패턴 · 후보 ${grid.length}개 · 고정: 횡보 ${ACCUM_FIXED.flatWindow}일, 평소 거래량 ${ACCUM_FIXED.baseWindow}일 중앙값, 신호일 ±${ACCUM_FIXED.maxDayMove * 100}%, 거래대금 ≥1억 · (${Date.now() - t0}ms)`);
console.log('\n[학습 2017~2022] — 선택은 여기서만');
console.table(Object.fromEntries(rows.map((r) => [name(r.p) + mark(r), cols(r.train)])));
console.log('\n[검증 2023~2026] — 참고용 전체');
console.table(Object.fromEntries(rows.map((r) => [name(r.p) + mark(r), cols(r.test)])));

console.log(`\n선택: ${name(chosen.p)}`);
const years = [...new Set(chosen.trades.map((t) => t.entryDate.slice(0, 4)))].sort();
console.table(Object.fromEntries(years.map((y) => [y, cols(summarize(chosen.trades.filter((t) => t.entryDate.startsWith(y))))])));

// 매집량 근사치(초과 거래량)가 클수록 좋은가? — 선택 조합 전체 거래를 4분위로 (관찰용, 선택에 미사용)
const closed = chosen.trades.filter((t) => !t.open).sort((a, b) => a.excess - b.excess);
const q = (k: number) => closed.slice(Math.floor((closed.length * k) / 4), Math.floor((closed.length * (k + 1)) / 4));
console.log('매집량 근사치 4분위 (선택 조합, 전체 기간):');
console.table(
  Object.fromEntries(
    [0, 1, 2, 3].map((k) => {
      const g: AccumTrade[] = q(k);
      return [`Q${k + 1} (${g[0]?.excess.toFixed(1)}~${g[g.length - 1]?.excess.toFixed(1)}일치)`, cols(summarize(g))];
    }),
  ),
);
const te = chosen.test!;
const pass = te.expectancyTrim > 0 && (te.excessVsBtc ?? -1) > 0;
console.log(`판정(검증 구간): 승률 ${pc(te.winRate)} · 상위1%제외 ${pc(te.expectancyTrim)} · BTC대비 ${pc(te.excessVsBtc)} → ${pass ? '통과' : '불통과'}`);
