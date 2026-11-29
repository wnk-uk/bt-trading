import assert from 'node:assert/strict';
import { openDb, getBars } from '../lib/db.mts';
import { prepare } from '../lib/strategy.mts';
import { accumSignal, simulateAccum, simulateBreakout, type AccumParams } from '../lib/accum.mts';

// 매집 전략 미래 데이터 누출 테스트: 잘린 데이터와 전체 데이터의 신호·완료 거래가 같아야 한다.
const P: AccumParams[] = [{ volMult: 3, flatRange: 0.2, trail: 0.1 }, { volMult: 5, flatRange: 0.1, trail: 0.2 }, { volMult: 0, flatRange: 0.1, trail: 0.15 }];
const db = openDb();
const btc = getBars(db, 'KRW-BTC');
const btcOpen = new Map(btc.map((b) => [b.date, b.open] as const));
const markets = (db.prepare('SELECT DISTINCT market FROM candles ORDER BY market LIMIT 40').all() as { market: string }[]).map((r) => r.market);
let checks = 0, signals = 0;
for (const m of markets) {
  const bars = getBars(db, m);
  const full = prepare(m, bars);
  for (const cut of [200, 800, bars.length - 40]) {
    if (cut < 100 || cut >= bars.length) continue;
    const part = prepare(m, bars.slice(0, cut));
    for (const p of P) {
      for (let i = 0; i < cut; i++) {
        const a = accumSignal(part, i, p), b = accumSignal(full, i, p);
        assert.equal(a, b, `${m} ${bars[i].date}`);
        if (a != null) signals++;
        checks++;
      }
      for (const sim of [simulateAccum, simulateBreakout]) {
        const closedPart = sim(part, btcOpen, 0, p).filter((t) => !t.open);
        assert.deepEqual(closedPart, sim(full, btcOpen, 0, p).slice(0, closedPart.length), `${m} ${sim.name} cut=${cut}`);
      }
    }
  }
}
db.close();
console.log(`test-accum OK · 신호 비교 ${checks}건 (신호 ${signals}건)`);
