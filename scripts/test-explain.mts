import assert from 'node:assert/strict';
import { loadUniverse } from '../lib/sim.mts';
import { TECHNIQUES } from '../lib/techniques.mts';
import { explainTrade } from '../lib/explain.mts';

// 거래 상세의 설명이 시뮬레이션과 맞는지: 모든 기법의 모든 거래에서
//   진입 조건(참고 제외)이 전부 ✓, 청산 완료 거래는 청산 조건이 ✓, 청산 제목이 규칙 종류와 맞는지 확인.
const u = loadUniverse();
const btc = u.series.find((s) => s.market === 'KRW-BTC')!;
const byMarket = new Map(u.series.map((s) => [s.market, s]));
for (const t of TECHNIQUES) {
  const trades = t.run(u);
  const titles = new Map<string, number>();
  for (const tr of trades) {
    const ex = explainTrade(t.how, byMarket.get(tr.market)!, btc, { signalDate: tr.signalDate, entryDate: tr.entryDate, exitDate: tr.exitDate, closed: !tr.open });
    const where = `${t.key} ${tr.market} ${tr.signalDate}`;
    for (const c of [...(ex.setup?.checks ?? []), ...ex.entry.checks]) assert.notEqual(c.pass, false, `${where} entry ${c.label} ${c.value}`);
    assert.ok(ex.summary, `${where} summary`);
    if (!tr.open) {
      assert.ok(ex.exit.checks.some((c) => c.pass === true), `${where} exit ${ex.exit.title}`);
      const kind = ex.exit.title.replace(/[\d.]+%|\d+일/g, '#');
      titles.set(kind, (titles.get(kind) ?? 0) + 1);
    }
  }
  console.log(`${t.key}: ${trades.length}건 OK`, Object.fromEntries(titles));
}
console.log('test-explain OK');
