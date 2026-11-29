import { loadUniverse } from '../lib/sim.mts';
import { summarize, type Stats } from '../lib/strategy.mts';
import { breakoutSignalArray, trendExt10SignalArray, simulateExit, exitLabel, type ExitSpec } from '../lib/exits.mts';

// 승률 개선 2차 (2026-11-28, 사용자: "지금은 승률 올리는 게 더 중요"). 실행 전에 확정한 설계:
//   진입 4 × 청산 5 = 20개. 익절·손절은 장중 체결(실시간 감시 가정), 30일 경과 시 다음 시가 정리.
//   선택 = 학습(2017~2022) 거래 ≥100건 & 상위 1% 제외 기대수익 > 0 중 승률 최대 1개.
//   판정 = 검증(2023~2026) 승률 ≥ 50% 그리고 상위 1% 제외 기대수익 > 0. BTC 대비는 보고만.
//   주의: 검증 구간은 이전 실험들에서 이미 여러 번 봄 → 최종 판단은 실시간 가상매매.
const SPLIT = '2023-01-01';
const MIN_TRAIN = 100;
const u = loadUniverse();
const t0 = Date.now();

const ENTRIES = [
  { name: '박스돌파 R10', sig: (s: (typeof u.series)[number]) => breakoutSignalArray(s, { volMult: 0, flatRange: 0.1 }) },
  { name: '박스돌파 R20', sig: (s: (typeof u.series)[number]) => breakoutSignalArray(s, { volMult: 0, flatRange: 0.2 }) },
  { name: '매집후돌파 K5R20', sig: (s: (typeof u.series)[number]) => breakoutSignalArray(s, { volMult: 5, flatRange: 0.2 }) },
  { name: '추세 이격10%+', sig: (s: (typeof u.series)[number]) => trendExt10SignalArray(s, u.bull) },
];
const EXITS: ExitSpec[] = [
  { kind: 'trail', trail: 0.1 },
  { kind: 'tpsl', tp: 0.05, sl: 0.1, maxDays: 30 },
  { kind: 'tpsl', tp: 0.1, sl: 0.1, maxDays: 30 },
  { kind: 'tpsl', tp: 0.1, sl: 0.2, maxDays: 30 },
  { kind: 'tpsl', tp: 0.2, sl: 0.1, maxDays: 30 },
];

const sigCache = ENTRIES.map((e) => u.series.map((s) => e.sig(s)));
const rows = ENTRIES.flatMap((e, ei) =>
  EXITS.map((x) => {
    const trades = u.series.flatMap((s, si) => simulateExit(s, sigCache[ei][si], x, u.btcOpen, u.btcLast));
    return { name: `${e.name} · ${exitLabel(x)}`, trades, train: summarize(trades.filter((t) => t.entryDate < SPLIT)), test: summarize(trades.filter((t) => t.entryDate >= SPLIT)) };
  }),
);

const pc = (x: number | null | undefined) => (x == null ? '—' : `${(x * 100).toFixed(1)}%`);
const cols = (s: Stats | null) =>
  s && { 거래: s.n, 승률: pc(s.winRate), 평균이익: pc(s.avgWin), 평균손실: pc(s.avgLoss), 기대: pc(s.expectancy), 상위1퍼제외: pc(s.expectancyTrim), BTC대비: pc(s.excessVsBtc), 보유일: s.avgDays.toFixed(1) };
const eligible = rows.filter((r) => r.train && r.train.n >= MIN_TRAIN && r.train.expectancyTrim > 0);
const chosen = eligible.length ? eligible.reduce((a, b) => (b.train!.winRate > a.train!.winRate ? b : a)) : null;
const mark = (r: (typeof rows)[number]) => (r === chosen ? ' ◀ 선택' : '') + (!eligible.includes(r) ? ' ×' : '');

console.log(`\n승률 개선 2차 · 진입 ${ENTRIES.length} × 청산 ${EXITS.length} · 비용 포함 · (${Date.now() - t0}ms)`);
console.log(`× = 선택 대상 아님 (학습 거래 <${MIN_TRAIN} 또는 상위1% 제외 기대수익 ≤ 0)`);
console.log('\n[학습 2017~2022] — 선택은 여기서만');
console.table(Object.fromEntries(rows.map((r) => [r.name + mark(r), cols(r.train)])));
console.log('\n[검증 2023~2026] — 참고용 전체');
console.table(Object.fromEntries(rows.map((r) => [r.name + mark(r), cols(r.test)])));

if (!chosen) console.log('선택 가능한 후보 없음');
else {
  console.log(`\n선택: ${chosen.name}`);
  const years = [...new Set(chosen.trades.map((t) => t.entryDate.slice(0, 4)))].sort();
  console.table(Object.fromEntries(years.map((y) => [y, cols(summarize(chosen.trades.filter((t) => t.entryDate.startsWith(y))))])));
  const te = chosen.test!;
  const pass = te.winRate >= 0.5 && te.expectancyTrim > 0;
  console.log(`판정(검증 구간): 승률 ${pc(te.winRate)} · 상위1%제외 ${pc(te.expectancyTrim)} · BTC대비 ${pc(te.excessVsBtc)} → ${pass ? '통과' : '불통과'}`);
}
