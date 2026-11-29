import type { DatabaseSync } from 'node:sqlite';
import { openDb } from './db.mts';

// 실제 투자 (2026-11-30 사용자: 투자자 선별 → 선별한 투자자에 실제 돈을 넣는 개념, 매매 히스토리는 실제로 쓴 돈만).
//   selections = 사용자가 고른 투자자와 넣을 금액. real_trades = 실제 업비트 체결 (자동매매가 연결되면 여기에 기록).
//   VALIDATION.md 기준을 통과하고 사용자가 금액·비중을 정하기 전에는 실주문을 내지 않는다 → 지금은 선별만 기록.

export type Selection = { id: number; investor_id: number; amount: number; selected_at: string; ended_at: string | null; note: string | null };
export type RealTrade = {
  id: number; selection_id: number | null; investor_id: number | null; market: string;
  side: 'buy' | 'sell'; price: number; volume: number; amount: number; fee: number; traded_at: string; order_uuid: string | null; note: string | null;
};

function ensure(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS selections (
      id          INTEGER PRIMARY KEY,
      investor_id INTEGER NOT NULL,     -- investors.id
      amount      REAL NOT NULL,        -- 이 투자자에게 맡길 실제 금액 (원)
      selected_at TEXT NOT NULL,        -- 고른 날 (yyyy-mm-dd, KST)
      ended_at    TEXT,                 -- 그만둔 날
      note        TEXT
    );
    CREATE TABLE IF NOT EXISTS real_trades (
      id           INTEGER PRIMARY KEY,
      selection_id INTEGER,             -- selections.id
      investor_id  INTEGER,
      market       TEXT NOT NULL,
      side         TEXT NOT NULL,       -- 'buy' | 'sell'
      price        REAL NOT NULL,       -- 실제 체결가
      volume       REAL NOT NULL,       -- 체결 수량 (코인)
      amount       REAL NOT NULL,       -- 체결 금액 (원)
      fee          REAL NOT NULL,       -- 실제 수수료 (원)
      traded_at    TEXT NOT NULL,       -- 체결 시각 (ISO)
      order_uuid   TEXT,                -- 업비트 주문 id
      note         TEXT
    );
  `);
}

function withDb<T>(f: (db: DatabaseSync) => T): T {
  const db = openDb();
  try { ensure(db); return f(db); } finally { db.close(); }
}

const todayKst = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);

export const listSelections = () => withDb((db) => db.prepare('SELECT * FROM selections ORDER BY ended_at IS NOT NULL, id DESC').all() as Selection[]);
export const listRealTrades = () => withDb((db) => db.prepare('SELECT * FROM real_trades ORDER BY traded_at DESC, id DESC').all() as RealTrade[]);

export function addSelection(investorId: number, amount: number, note: string | null) {
  if (!Number.isInteger(investorId) || !(amount >= 5_000)) throw new Error('투자자 번호와 5,000원 이상 금액이 필요합니다');
  return withDb((db) => {
    const open = db.prepare('SELECT id FROM selections WHERE investor_id = ? AND ended_at IS NULL').get(investorId);
    if (open) throw new Error(`투자자 #${investorId}는 이미 선별되어 있습니다`);
    db.prepare('INSERT INTO selections (investor_id, amount, selected_at, note) VALUES (?, ?, ?, ?)').run(investorId, amount, todayKst(), note);
  });
}

export const endSelection = (id: number) => withDb((db) => { db.prepare('UPDATE selections SET ended_at = ? WHERE id = ? AND ended_at IS NULL').run(todayKst(), id); });
