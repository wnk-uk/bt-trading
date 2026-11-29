import assert from 'node:assert/strict';
import { openDb, getBars } from '../lib/db.mts';
import { prepare, btcBullByDate } from '../lib/strategy.mts';
import { breakoutSignalArray, trendExt10SignalArray, simulateExit, type ExitSpec } from '../lib/exits.mts';

// 진입 신호 배열·청산 시뮬레이션의 미래 데이터 누출 테스트.
const EXITS: ExitSpec[] = [{ kind: 'trail', trail: 0.1 }, { kind: 'tpsl', tp: 0.1, sl: 0.1, maxDays: 30 }, { kind: 'tpsl', tp: 0.05, sl: 0.2, maxDays: 30 }];
const db = openDb();
const btc = getBars(db, 'KRW-BTC');
const btcOpen = new Map(btc.map((b) => [b.date, b.open] as const));
const fullBull = btcBullByDate(btc);
const markets = (db.prepare('SELECT DISTINCT market FROM candles ORDER BY market LIMIT 40').all() as { market: string }[]).map((r) => r.market);
let checks = 0, trades = 0;
for (const m of markets) {
  const bars = getBars(db, m);
  const full = prepare(m, bars);
  const sigFull = [breakoutSignalArray(full, { volMult: 0, flatRange: 0.1 }), trendExt10SignalArray(full, fullBull)];
  for (const cut of [300, 900, bars.length - 40]) {
    if (cut < 120 || cut >= bars.length) continue;
    const part = prepare(m, bars.slice(0, cut));
    const partBull = btcBullByDate(btc.filter((b) => b.date <= bars[cut - 1].date));
    const sigPart = [breakoutSignalArray(part, { volMult: 0, flatRange: 0.1 }), trendExt10SignalArray(part, partBull)];
    for (let k = 0; k < sigPart.length; k++) {
      assert.deepEqual(sigPart[k], sigFull[k].slice(0, cut), `${m} signals ${k} cut=${cut}`);
      checks += cut;
      for (const e of EXITS) {
        const closedPart = simulateExit(part, sigPart[k], e, btcOpen, 0).filter((t) => !t.open);
        assert.deepEqual(closedPart, simulateExit(full, sigFull[k], e, btcOpen, 0).slice(0, closedPart.length), `${m} ${e.kind} cut=${cut}`);
        trades += closedPart.length;
      }
    }
  }
}
db.close();
console.log(`test-exits OK · 신호 비교 ${checks}건 · 완료 거래 비교 ${trades}건`);
