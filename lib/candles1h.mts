import type { DatabaseSync } from 'node:sqlite';
import { minuteCandles } from './upbit.mts';
import type { Bar } from './db.mts';

// 1시간봉 (2026-11-30 사용자: 하루 한 번 매수로는 데이터가 안 쌓임 → 가상 투자자 리그는 1시간봉 기준).
//   date = 봉 시작 시각 UTC 'yyyy-mm-ddTHH:00Z' (완성된 봉만 저장). 일봉 화면·기존 기법은 candles(일봉)를 그대로 쓴다.
export const HOURS_BACKFILL = 24 * 365; // 처음 수집할 기간 (1년)

export function ensure1h(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS candles_1h (
    market TEXT NOT NULL, date TEXT NOT NULL,
    open REAL NOT NULL, high REAL NOT NULL, low REAL NOT NULL, close REAL NOT NULL, volume REAL NOT NULL, value REAL NOT NULL,
    PRIMARY KEY (market, date)
  )`);
}

export const hourKey = (ms: number) => new Date(ms).toISOString().slice(0, 13) + ':00Z';
export const currentHour = () => hourKey(Date.now()); // 진행 중인 봉 (저장 안 함)

/** 한 종목 1시간봉 증분 수집. 반환: 새로 저장한 봉 수. */
export async function collect1h(db: DatabaseSync, market: string): Promise<number> {
  ensure1h(db);
  const latest = (db.prepare('SELECT MAX(date) AS d FROM candles_1h WHERE market = ?').get(market) as { d: string | null }).d;
  const floor = latest ?? hourKey(Date.now() - HOURS_BACKFILL * 3_600_000);
  const now = currentHour();
  const ins = db.prepare('INSERT OR REPLACE INTO candles_1h VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  let to: string | undefined, n = 0;
  for (;;) {
    const batch = await minuteCandles(market, 60, to);
    if (!batch.length) break;
    let stop = false;
    db.exec('BEGIN');
    for (const c of batch) {
      const date = c.candle_date_time_utc.slice(0, 13) + ':00Z';
      if (date <= floor) { stop = true; break; }
      if (date >= now) continue;
      ins.run(market, date, c.opening_price, c.high_price, c.low_price, c.trade_price, c.candle_acc_trade_volume, c.candle_acc_trade_price);
      n++;
    }
    db.exec('COMMIT');
    if (stop || batch.length < 200) break;
    to = batch[batch.length - 1].candle_date_time_utc + 'Z';
  }
  return n;
}

export function getBars1h(db: DatabaseSync, market: string): Bar[] {
  ensure1h(db);
  return db.prepare('SELECT date, open, high, low, close, volume, value FROM candles_1h WHERE market = ? ORDER BY date').all(market) as Bar[];
}
