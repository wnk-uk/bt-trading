import { loadUniverse } from '../lib/sim.mts';
import { runPortfolio, perf, REBAL_DAYS, type PortfolioConfig, type EquityPoint, type PerfStats } from '../lib/portfolio.mts';

// 상대강도 순위 포트폴리오 검증 (2026-11-28). 실행 전에 확정한 설계:
//   후보 8개 = lookback {20,60}일 × 상위 N {5,10} × 국면 필터 {켬,끔}. 주간 리밸런싱, 절대 모멘텀(L일 수익 > 0).
//   기간: 2018-07-02(BTC 280일선 계산 가능 시점) ~. 학습 < 2023-01-01 ≤ 검증 (하나의 연속 자산곡선을 구간으로 나눠 평가).
//   선택 = 학습 구간 샤프 최대 1개. 판정 = 검증 구간에서 BTC 보유보다 CAGR 높고 MDD가 나쁘지 않을 것.
const START = '2018-07-02';
const SPLIT = '2023-01-01';

const u = loadUniverse();
const btc = u.series.find((s) => s.market === 'KRW-BTC')!;
const t0 = Date.now();

const configs: PortfolioConfig[] = [];
for (const lookback of [20, 60]) for (const topN of [5, 10]) for (const regime of [true, false]) configs.push({ lookback, topN, regime });

const name = (c: PortfolioConfig) => `${c.lookback}일 · 상위${c.topN} · 국면${c.regime ? '켬' : '끔'}`;
const split = (pts: EquityPoint[]) => [pts.filter((p) => p.date < SPLIT), pts.filter((p) => p.date >= SPLIT)] as const;
const results = configs.map((c) => {
  const pts = runPortfolio(u.series, btc, u.bull, c, START);
  const [tr, te] = split(pts);
  return { c, pts, train: perf(tr, 'equity'), test: perf(te, 'equity'), all: perf(pts, 'equity') };
});
const [btcTr, btcTe] = split(results[0].pts);
const btcTrain = perf(btcTr, 'btc'), btcTest = perf(btcTe, 'btc'), btcAll = perf(results[0].pts, 'btc');

const pc = (x: number) => `${(x * 100).toFixed(1)}%`;
const cols = (s: PerfStats) => ({ CAGR: pc(s.cagr), MDD: pc(s.mdd), 샤프: s.sharpe.toFixed(2), 누적: pc(s.total) });
const chosen = results.reduce((a, b) => (b.train.sharpe > a.train.sharpe ? b : a));
const mark = (r: (typeof results)[number]) => (r === chosen ? ' ◀ 선택' : '');

console.log(`\n상대강도 순위 포트폴리오 · ${START} ~ · ${REBAL_DAYS}일 리밸런싱 · 후보 ${configs.length}개 (${Date.now() - t0}ms) · 생존종목 기준`);
console.log('\n[학습 2018-07 ~ 2022] — 선택은 여기서만');
console.table({ 'BTC 보유': cols(btcTrain), ...Object.fromEntries(results.map((r) => [name(r.c) + mark(r), cols(r.train)])) });
console.log('\n[검증 2023 ~ 2026-11] — 참고용 전체');
console.table({ 'BTC 보유': cols(btcTest), ...Object.fromEntries(results.map((r) => [name(r.c) + mark(r), cols(r.test)])) });

console.log(`\n선택: ${name(chosen.c)}`);
const years = [...new Set(chosen.pts.map((p) => p.date.slice(0, 4)))];
console.table(
  Object.fromEntries(
    years.map((y) => {
      const pts = chosen.pts.filter((p) => p.date.slice(0, 4) === y);
      const s = perf(pts, 'equity'), b = perf(pts, 'btc');
      const avgHold = pts.reduce((a, p) => a + p.holdings, 0) / pts.length;
      return [y, { 전략: pc(s.total), BTC: pc(b.total), 전략MDD: pc(s.mdd), BTC_MDD: pc(b.mdd), 평균보유: avgHold.toFixed(1) }];
    }),
  ),
);
const pass = chosen.test.cagr > btcTest.cagr && chosen.test.mdd >= btcTest.mdd;
console.log(
  `판정(검증 구간): CAGR ${pc(chosen.test.cagr)} vs BTC ${pc(btcTest.cagr)} · MDD ${pc(chosen.test.mdd)} vs BTC ${pc(btcTest.mdd)} → ${pass ? '통과' : '불통과'}`,
);
console.log(`전체 기간: 전략 CAGR ${pc(chosen.all.cagr)} / MDD ${pc(chosen.all.mdd)} · BTC CAGR ${pc(btcAll.cagr)} / MDD ${pc(btcAll.mdd)}`);
