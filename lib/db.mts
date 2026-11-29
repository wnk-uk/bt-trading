import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const DB_PATH = 'data/bt.db';

/** Open the SQLite database and ensure the schema exists. */
export function openDb(path: string = DB_PATH): DatabaseSync {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout = 5000'); // 실시간 감시(scripts/watch.mts)와 매일 작업이 동시에 쓸 수 있음
  db.exec(`
    CREATE TABLE IF NOT EXISTS candles (
      market TEXT NOT NULL,  -- e.g. KRW-BTC
      date   TEXT NOT NULL,  -- yyyy-mm-dd, UTC 00:00 (= KST 09:00) daily bar start; completed bars only
      open   REAL NOT NULL,
      high   REAL NOT NULL,
      low    REAL NOT NULL,
      close  REAL NOT NULL,
      volume REAL NOT NULL,  -- coin units
      value  REAL NOT NULL,  -- KRW traded
      PRIMARY KEY (market, date)
    );
    -- Listing history: lets us keep delisted coins' data and measure survivorship going forward.
    CREATE TABLE IF NOT EXISTS markets (
      market       TEXT PRIMARY KEY,
      korean_name  TEXT NOT NULL,
      english_name TEXT NOT NULL,
      warning      INTEGER NOT NULL DEFAULT 0,  -- 업비트 투자유의
      first_seen   TEXT NOT NULL,
      last_seen    TEXT NOT NULL,
      delisted_at  TEXT                         -- first collection date where the market was absent
    );
    -- 실시간 가상매매 기록 (scripts/paper.mts). 신호 행은 한 번 쓰면 체결값 채우기 외에는 수정하지 않는다.
    CREATE TABLE IF NOT EXISTS paper_trades (
      id               INTEGER PRIMARY KEY,
      variant          TEXT NOT NULL,   -- 'regime' | 'noregime' | 'ext10' | 'bo-tpsl' | 'bo-tight'
      market           TEXT NOT NULL,
      signal_date      TEXT NOT NULL,   -- 진입 신호를 낸 봉 (그 날 종가 기준)
      entry_date       TEXT,            -- 체결 봉 (신호 다음 봉 시가)
      entry_price      REAL,
      exit_signal_date TEXT,
      exit_date        TEXT,
      exit_price       REAL,
      ret              REAL,            -- 비용 차감 순수익률
      btc_entry        REAL,
      btc_exit         REAL,
      recorded_at      TEXT NOT NULL    -- 신호를 기록한 실제 시각 (사후 기록이 아님을 증명)
      -- + adv(신호일 20일 평균 거래대금) · slip(편도 슬리피지) · mcap(신호 시점 시총, 확인 안 되면 NULL) · stake(투입액) — 아래 ALTER
    );
    CREATE TABLE IF NOT EXISTS paper_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    -- 실시간 감시 (scripts/watch.mts, 모의 모드: 주문 없이 기록만). bo-tpsl 포지션별로 익절/손절가에 처음 닿은 체결.
    CREATE TABLE IF NOT EXISTS watch_events (
      paper_id    INTEGER PRIMARY KEY,  -- paper_trades.id (포지션당 1건: 실제라면 여기서 청산)
      market      TEXT NOT NULL,
      kind        TEXT NOT NULL,        -- 'tp' | 'sl'
      trigger_px  REAL NOT NULL,        -- 익절/손절 기준가 (진입 봉 시가 × (1 ± x))
      price       REAL NOT NULL,        -- 처음 닿은 체결가 (슬리피지·수수료 전)
      trade_at    TEXT NOT NULL,        -- 그 체결 시각 (업비트 체결 시각, ISO UTC)
      watching_since TEXT NOT NULL      -- 이 포지션 감시를 시작한 시각 (그 전 장중 움직임은 못 봄)
    );
    -- 시가총액 (scripts/mcap.mts, CoinGecko). 매칭된 상장 종목만. 실시간 가상매매 투입액에 씀.
    CREATE TABLE IF NOT EXISTS market_caps (
      market     TEXT PRIMARY KEY,
      cg_id      TEXT NOT NULL,
      mcap_krw   REAL NOT NULL,
      rank       INTEGER,
      fetched_at TEXT NOT NULL
    );
  `);
  // paper_trades 2026-11-28 추가 열: 신호 시점의 유동성·시총으로 정한 슬리피지와 투입액
  const cols = new Set((db.prepare('PRAGMA table_info(paper_trades)').all() as { name: string }[]).map((c) => c.name));
  for (const [c, t] of [['adv', 'REAL'], ['slip', 'REAL'], ['mcap', 'REAL'], ['stake', 'REAL']] as const) {
    if (!cols.has(c)) db.exec(`ALTER TABLE paper_trades ADD COLUMN ${c} ${t}`);
  }
  return db;
}

export type Bar = {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  value: number;
};

/** All bars for a market, oldest first. */
export function getBars(db: DatabaseSync, market: string): Bar[] {
  return db
    .prepare('SELECT date, open, high, low, close, volume, value FROM candles WHERE market = ? ORDER BY date ASC')
    .all(market) as Bar[];
}
