import { loadUniverse } from '../lib/sim.mts';
import { summarize, type Stats } from '../lib/strategy.mts';
import { simulateBreakout, BREAKOUT_WAIT, type AccumParams } from '../lib/accum.mts';

// 매집 후 돌파 검증 (2026-11-28). 실행 전에 확정한 설계:
//   후보 12개 = K {3,5} × R {10,20%} × T {10,15,20%} (매집 신호와 동일), 돌파 대기 20일.
//   선택 = 학습(2017~2022) 거래 ≥ MIN_TRAIN 중 "상위 1% 제외 기대수익" 최대 1개.
//   판정 = 검증(2023~2026) 상위 1% 제외 > 0 그리고 BTC 대비 > 0.
//   대조군(선택 대상 아님) = K0(거래량 조건 없음): 횡보 박스 돌파만. 거래량 폭발의 기여를 본다.
const SPLIT = '2023-01-01';
const MIN_TRAIN = 100;
const u = loadUniverse();
const t0 = Date.now();

const grid: AccumParams[] = [];
for (const volMult of [3, 5, 0]) for (const flatRange of [0.1, 0.2]) for (const trail of [0.1, 0.15, 0.2]) grid.push({ volMult, flatRange, trail });
const isControl = (p: AccumParams) => p.volMult === 0;
const name = (p: AccumParams) => `${isControl(p) ? '대조 K0' : `K${p.volMult}`} · 횡보≤${p.flatRange * 100}% · 고점−${p.trail * 100}%`;

const rows = grid.map((p) => {
  const trades = u.series.flatMap((s) => simulateBreakout(s, u.btcOpen, u.btcLast, p));
  return { p, trades, train: summarize(trades.filter((t) => t.entryDate < SPLIT)), test: summarize(trades.filter((t) => t.entryDate >= SPLIT)) };
});

const pc = (x: number | null | undefined) => (x == null ? '—' : `${(x * 100).toFixed(2)}%`);
const cols = (s: Stats | null) =>
  s && { 거래: s.n, 승률: pc(s.winRate), 기대: pc(s.expectancy), 상위1퍼제외: pc(s.expectancyTrim), 중앙값: pc(s.median), BTC대비: pc(s.excessVsBtc), 보유일: s.avgDays.toFixed(1) };
const eligible = rows.filter((r) => !isControl(r.p) && r.train && r.train.n >= MIN_TRAIN);
const chosen = eligible.length ? eligible.reduce((a, b) => (b.train!.expectancyTrim > a.train!.expectancyTrim ? b : a)) : null;
const mark = (r: (typeof rows)[number]) => (r === chosen ? ' ◀ 선택' : '') + (!isControl(r.p) && (r.train?.n ?? 0) < MIN_TRAIN ? ' (표본부족)' : '');

console.log(`\n매집 후 돌파 · 후보 12개 + 대조군 6개 · 돌파 대기 ${BREAKOUT_WAIT}일 · 선택은 학습 거래 ≥${MIN_TRAIN}건 · (${Date.now() - t0}ms)`);
console.log('\n[학습 2017~2022] — 선택은 여기서만');
console.table(Object.fromEntries(rows.map((r) => [name(r.p) + mark(r), cols(r.train)])));
console.log('\n[검증 2023~2026] — 참고용 전체');
console.table(Object.fromEntries(rows.map((r) => [name(r.p) + mark(r), cols(r.test)])));

if (!chosen) {
  console.log('선택 가능한 후보 없음 (학습 거래 수 부족)');
} else {
  console.log(`\n선택: ${name(chosen.p)}`);
  const years = [...new Set(chosen.trades.map((t) => t.entryDate.slice(0, 4)))].sort();
  console.table(Object.fromEntries(years.map((y) => [y, cols(summarize(chosen.trades.filter((t) => t.entryDate.startsWith(y))))])));
  const ctrl = rows.find((r) => isControl(r.p) && r.p.flatRange === chosen.p.flatRange && r.p.trail === chosen.p.trail)!;
  console.log(`대조군(같은 R·T, 거래량 조건 없음) 검증 구간: 승률 ${pc(ctrl.test?.winRate)} · 상위1%제외 ${pc(ctrl.test?.expectancyTrim)} · BTC대비 ${pc(ctrl.test?.excessVsBtc)}`);
  const te = chosen.test!;
  const pass = te.expectancyTrim > 0 && (te.excessVsBtc ?? -1) > 0;
  console.log(`판정(검증 구간): 승률 ${pc(te.winRate)} · 상위1%제외 ${pc(te.expectancyTrim)} · BTC대비 ${pc(te.excessVsBtc)} → ${pass ? '통과' : '불통과'}`);
}
