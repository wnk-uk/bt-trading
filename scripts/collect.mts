import { openDb } from '../lib/db.mts';
import { krwMarkets, dayCandles } from '../lib/upbit.mts';

// 업비트 원화마켓 전 종목 일봉 수집 (증분). 진행 중인 당일 봉은 저장하지 않는다.
const today = new Date().toISOString().slice(0, 10); // UTC date = 현재 진행 중인 일봉
const db = openDb();
const markets = await krwMarkets();

// 상장 이력 기록: 이번 목록에 없는 기존 종목은 폐지로 표시 (시세는 DB에 보존됨).
const upsert = db.prepare(`
  INSERT INTO markets (market, korean_name, english_name, warning, first_seen, last_seen)
  VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT(market) DO UPDATE SET korean_name = excluded.korean_name, english_name = excluded.english_name,
    warning = excluded.warning, last_seen = excluded.last_seen, delisted_at = NULL`);
for (const m of markets) upsert.run(m.market, m.korean_name, m.english_name, m.warning ? 1 : 0, today, today);
const delisted = db
  .prepare('UPDATE markets SET delisted_at = ? WHERE last_seen < ? AND delisted_at IS NULL RETURNING market')
  .all(today, today) as { market: string }[];
if (delisted.length) console.log(`폐지 감지: ${delisted.map((d) => d.market).join(', ')}`);

const latestStmt = db.prepare('SELECT MAX(date) AS d FROM candles WHERE market = ?');
const insert = db.prepare(`INSERT OR REPLACE INTO candles (market, date, open, high, low, close, volume, value)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);

let added = 0, i = 0;
for (const { market } of markets) {
  i++;
  const latest = (latestStmt.get(market) as { d: string | null }).d;
  let to: string | undefined;
  let n = 0;
  page: for (;;) {
    const batch = await dayCandles(market, to);
    if (batch.length === 0) break;
    db.exec('BEGIN');
    for (const c of batch) {
      const date = c.candle_date_time_utc.slice(0, 10);
      if (latest && date <= latest) { db.exec('COMMIT'); break page; }
      if (date >= today) continue; // incomplete bar
      insert.run(market, date, c.opening_price, c.high_price, c.low_price, c.trade_price,
        c.candle_acc_trade_volume, c.candle_acc_trade_price);
      n++;
    }
    db.exec('COMMIT');
    if (batch.length < 200) break;
    to = batch[batch.length - 1].candle_date_time_utc + 'Z';
  }
  added += n;
  if (n > 0) console.log(`[${i}/${markets.length}] ${market} +${n}`);
}

// 화면 캐시 무효화 지점: 전 종목 수집이 끝난 뒤 한 번만 갱신 (수집 도중엔 이전 데이터를 계속 보여준다)
db.prepare("INSERT INTO paper_meta (key, value) VALUES ('data_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(new Date().toISOString());

const { c, m } = db.prepare('SELECT COUNT(*) AS c, COUNT(DISTINCT market) AS m FROM candles').get() as { c: number; m: number };
console.log(`완료: 신규 ${added}봉 · 전체 ${m}종목 ${c}봉 (기준일 < ${today} UTC)`);
db.close();
