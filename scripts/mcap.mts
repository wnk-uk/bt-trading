import { openDb } from '../lib/db.mts';
import { updateMarketCaps } from '../lib/mcap.mts';

// 매일 작업: 시총 갱신 (CoinGecko). 실패해도 매일 작업을 막지 않음 — 실시간 가상매매는 마지막으로 받은 시총을 씀.
const db = openDb();
try {
  const r = await updateMarketCaps(db);
  console.log(`시총 갱신 · ${r.matched}/${r.total}종목 매칭`);
} catch (e) {
  console.log('시총 갱신 실패 (이전 값 유지):', (e as Error).message);
} finally {
  db.close();
}
