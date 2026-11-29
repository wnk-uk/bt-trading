import { openDb } from '../lib/db.mts';
import { krwMarkets } from '../lib/upbit.mts';
import { collect1h } from '../lib/candles1h.mts';

// 전 종목 1시간봉 증분 수집 (처음이면 1년치, 약 30분). 실시간 매매 엔진도 매시간 같은 함수를 쓴다.
const db = openDb();
const markets = await krwMarkets();
let added = 0, i = 0;
const t0 = Date.now();
for (const { market } of markets) {
  i++;
  const n = await collect1h(db, market);
  added += n;
  if (n > 0 && (n > 24 || i % 50 === 0)) console.log(`[${i}/${markets.length}] ${market} +${n} (${Math.round((Date.now() - t0) / 1000)}초)`);
}
db.prepare("INSERT INTO paper_meta (key, value) VALUES ('data_version_1h', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(new Date().toISOString());
console.log(`1시간봉 완료: 신규 ${added}봉 · ${markets.length}종목 (${Math.round((Date.now() - t0) / 1000)}초)`);
db.close();
