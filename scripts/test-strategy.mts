import assert from 'node:assert/strict';
import { openDb, getBars } from '../lib/db.mts';
import { prepare, simulate, btcBullByDate, entrySignal, exitSignal, netReturn, grossReturn, buyFill, sellFill, VARIANTS, BASE_PARAMS, type Params } from '../lib/strategy.mts';

const PARAMS: Params[] = [BASE_PARAMS, { minExt: 0.05, exitBuffer: 0.03, exitConfirm: 2 }];

// 미래 데이터 누출 테스트: 데이터를 t에서 자른 결과와 전체 데이터의 t 시점 결과가 같아야 한다.
const db = openDb();
const btc = getBars(db, 'KRW-BTC');
const markets = ['KRW-BTC', 'KRW-ETH', 'KRW-XRP', 'KRW-DOGE', 'KRW-SOL', 'KRW-ARDR'];
let checks = 0;
for (const m of markets) {
  const bars = getBars(db, m);
  const full = prepare(m, bars);
  const fullBull = btcBullByDate(btc);
  for (const cut of [100, 400, 1000, 2000, bars.length - 30]) {
    if (cut >= bars.length || cut < 60) continue;
    const part = prepare(m, bars.slice(0, cut));
    const date = bars[cut - 1].date;
    const partBull = btcBullByDate(btc.filter((b) => b.date <= date));
    for (let i = 0; i < cut; i++) {
      for (const p of PARAMS) {
        for (const v of VARIANTS) {
          assert.equal(entrySignal(part, i, partBull.get(bars[i].date), v, p), entrySignal(full, i, fullBull.get(bars[i].date), v, p), `${m} entry ${bars[i].date}`);
        }
        assert.equal(exitSignal(part, i, p), exitSignal(full, i, p), `${m} exit ${bars[i].date}`);
      }
      checks++;
    }
    // 잘린 데이터에서 청산 완료된 거래는 전체 데이터에서도 똑같이 존재해야 한다.
    const btcOpen = new Map(btc.map((b) => [b.date, b.open] as const));
    for (const v of VARIANTS) for (const p of PARAMS) {
      const closedPart = simulate(part, partBull, btcOpen, 0, v, p).filter((t) => !t.open);
      const fullTrades = simulate(full, fullBull, btcOpen, 0, v, p);
      assert.deepEqual(closedPart, fullTrades.slice(0, closedPart.length), `${m} trades cut=${cut} ${v}`);
    }
  }
}
db.close();

// 비용 계산: 가격 변화가 없으면 왕복 비용만큼 손실
const rt = netReturn(buyFill(100, 0.001), sellFill(100, 0.001));
assert.ok(Math.abs(rt - ((0.999 * 0.9995) / (1.001 * 1.0005) - 1)) < 1e-12);
assert.ok(Math.abs(grossReturn(buyFill(100, 0.003), sellFill(100, 0.003), 0.003)) < 1e-12, 'gross of flat price = 0');
assert.ok(Math.abs(grossReturn(buyFill(100, 0.003), sellFill(110, 0.003), 0.003) - 0.1) < 1e-12, 'gross +10%');
console.log(`test-strategy OK · 신호 비교 ${checks}건 · 왕복 비용 ${(rt * 100).toFixed(3)}%`);
