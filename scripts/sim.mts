import { runSim } from '../lib/sim.mts';
import { COST, SLIP_TIERS, VARIANTS, VARIANT_LABEL, type Stats } from '../lib/strategy.mts';

// 과거 가상매매 결과 출력. 규칙은 lib/strategy.mts.
const t0 = Date.now();
const r = runSim();
const p = (x: number | null) => (x == null ? '—' : `${(x * 100).toFixed(2)}%`);
const row = (s: Stats | null) =>
  s && {
    거래: s.n, 승률: p(s.winRate), 평균이익: p(s.avgWin), 평균손실: p(s.avgLoss), 손익비: s.payoff.toFixed(2),
    기대수익: p(s.expectancy), 상위1퍼제외: p(s.expectancyTrim), 중앙값: p(s.median), t값: s.t.toFixed(2), 보유일: s.avgDays.toFixed(1),
    BTC대비: p(s.excessVsBtc), BTC보다나음: p(s.beatBtc),
  };

console.log(`\n과거 가상매매 · ${r.from} ~ ${r.asOf} · ${r.markets}종목(생존종목 기준) · 비용 수수료 ${COST.fee * 100}%+슬리피지 거래대금별 ${SLIP_TIERS.map((t) => `${t.slip * 100}%`).join('/')} 편도`);
console.table(Object.fromEntries(VARIANTS.map((v) => [VARIANT_LABEL[v], row(r.variants[v].stats)])));
for (const v of VARIANTS) {
  console.log(`\n연도별 (진입 연도) · ${VARIANT_LABEL[v]}`);
  console.table(Object.fromEntries(r.variants[v].byYear.map((y) => [y.year, row(y.stats)])));
  const ys = r.variants[v].byYear.filter((y) => y.stats);
  console.log(`기대수익 플러스 연도 ${ys.filter((y) => y.stats!.expectancy > 0).length}/${ys.length}`);
  const open = r.variants[v].trades.filter((t) => t.open);
  console.log(`보유 중(미청산) ${open.length}건: ${open.map((t) => `${t.market} ${p(t.ret)}`).join(', ') || '없음'}`);
}
console.log(`\n(${Date.now() - t0}ms) t값은 거래 기간이 겹쳐 과대평가될 수 있음.`);
