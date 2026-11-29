import type { DatabaseSync } from 'node:sqlite';
import { openDb, getBars, DB_PATH, type Bar } from './db.mts';
import { prepare, entrySignal, exitSignal, buyFill, sellFill, netReturn, slipFor, btcBullByDate, VARIANTS, VARIANT_LABEL, VARIANT_PARAMS, type Trade, type Variant } from './strategy.mts';
import { breakoutSignalArray, tpslCheck, TPSL_VARIANTS, isTpslVariant, type TpslVariant } from './exits.mts';
import { getMarketCaps } from './mcap.mts';
import { stakeFor } from './sizing.mts';

// 실시간 가상매매: 매일 수집 직후 실행. 과거 가상매매와 같은 규칙(lib/strategy.mts) + 투자유의 종목 제외.
// 통과 기준 (사용자 확정 2026-11-28): 시작 후 28일 이상 + 청산 완료 30건 이상 (변형별).
export const PAPER_MIN_DAYS = 28;
export const PAPER_MIN_TRADES = 30;

// 'bo-tpsl' = 매집 후 돌파 + 장중 익절10/손절20 (lib/exits.mts BO_TPSL, 2026-11-28 추가).
// 'bo-tight' = 박스돌파(횡보 ≤10%) + 장중 익절20/손절5 (BO_TIGHT, 2026-11-29 가설).
//   일봉 고가·저가로 익절/손절 판정 (과거 가상매매와 같은 가정). 실제 장중 도달 순서는 scripts/watch.mts가 따로 기록.
export type PaperVariant = Variant | TpslVariant;
export const PAPER_VARIANTS: PaperVariant[] = [...VARIANTS, ...(Object.keys(TPSL_VARIANTS) as TpslVariant[])];
export const PAPER_LABEL: Record<PaperVariant, string> = { ...VARIANT_LABEL, 'bo-tpsl': '돌파 + 익절10/손절20', 'bo-tight': '박스돌파 + 익절20/손절5' };

export type PaperRow = {
  id: number;
  variant: PaperVariant;
  market: string;
  signal_date: string;
  entry_date: string | null;
  entry_price: number | null;
  exit_signal_date: string | null;
  exit_date: string | null;
  exit_price: number | null;
  ret: number | null;
  btc_entry: number | null;
  btc_exit: number | null;
  recorded_at: string;
  adv: number | null;
  slip: number | null; // 이 열 도입 전 신호는 runPaper 0단계가 채움
  mcap: number | null;
  stake: number | null;
};

const firstBarAfter = (bars: Bar[], date: string) => bars.find((b) => b.date > date);
const meta = (db: DatabaseSync, key: string) => (db.prepare('SELECT value FROM paper_meta WHERE key = ?').get(key) as { value: string } | undefined)?.value;
const setMeta = (db: DatabaseSync, key: string, value: string) =>
  db.prepare('INSERT INTO paper_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);

/** 변형별 키 도입 전(전체 공통 start_date/last_signal_date)의 기록을 regime·noregime 키로 옮긴다. */
function migrateLegacyMeta(db: DatabaseSync) {
  for (const key of ['start_date', 'last_signal_date']) {
    const v = meta(db, key);
    if (v == null) continue;
    for (const variant of ['regime', 'noregime'] as Variant[]) if (!meta(db, `${key}:${variant}`)) setMeta(db, `${key}:${variant}`, v);
    db.prepare('DELETE FROM paper_meta WHERE key = ?').run(key);
  }
}

export type PaperRunLog ={ asOf: string; filledEntries: number; filledExits: number; newEntries: number; newExits: number; skipped: boolean };

/** 체결 채우기 → (아직 처리 안 한 날이면) 오늘 종가 기준 신호 기록. 같은 날 여러 번 돌려도 결과 동일. */
export function runPaper(path: string = DB_PATH): PaperRunLog {
  const db = openDb(path);
  try {
    const asOf = (db.prepare('SELECT MAX(date) AS d FROM candles').get() as { d: string }).d;
    const btc = getBars(db, 'KRW-BTC');
    const btcOpen = new Map(btc.map((b) => [b.date, b.open] as const));
    const barsCache = new Map<string, Bar[]>();
    const bars = (m: string) => barsCache.get(m) ?? barsCache.set(m, getBars(db, m)).get(m)!;
    const log: PaperRunLog = { asOf, filledEntries: 0, filledExits: 0, newEntries: 0, newExits: 0, skipped: false };

    db.exec('BEGIN IMMEDIATE'); // 읽은 뒤 쓰기로 올리면 watch.mts 쓰기와 겹칠 때 대기 없이 SQLITE_BUSY가 난다
    const caps = getMarketCaps(db);
    // 신호 시점 유동성(20일 평균 거래대금)·시총 → 슬리피지·투입액
    const sizing = (market: string, adv: number | null) => {
      const mcap = caps.get(market)?.mcap ?? null;
      return { adv, slip: slipFor(adv), mcap, stake: stakeFor(adv, mcap) };
    };
    // 0) 열 도입 전 신호: 신호일 기준으로 채움
    for (const r of db.prepare('SELECT * FROM paper_trades WHERE slip IS NULL').all() as PaperRow[]) {
      const b = bars(r.market);
      const z = sizing(r.market, prepare(r.market, b).avgValue20[b.findIndex((x) => x.date === r.signal_date)] ?? null);
      db.prepare('UPDATE paper_trades SET adv = ?, slip = ?, mcap = ?, stake = ? WHERE id = ?').run(z.adv, z.slip, z.mcap, z.stake, r.id);
    }
    // 1) 대기 중인 진입 체결: 신호 다음 봉 시가
    for (const r of db.prepare('SELECT * FROM paper_trades WHERE entry_price IS NULL').all() as PaperRow[]) {
      const b = firstBarAfter(bars(r.market), r.signal_date);
      if (!b) continue;
      db.prepare('UPDATE paper_trades SET entry_date = ?, entry_price = ?, btc_entry = ? WHERE id = ?').run(b.date, buyFill(b.open, r.slip!), btcOpen.get(b.date) ?? null, r.id);
      log.filledEntries++;
    }
    // 1b) 익절·손절 변형 보유분: 진입 봉부터 장중 익절/손절 판정. 기간 초과면 청산 신호만 (아래 2에서 다음 시가 체결)
    for (const r of db.prepare('SELECT * FROM paper_trades WHERE entry_price IS NOT NULL AND exit_signal_date IS NULL').all() as PaperRow[]) {
      if (!isTpslVariant(r.variant)) continue;
      const b = bars(r.market);
      const ent = b.findIndex((x) => x.date === r.entry_date);
      for (let j = ent; j < b.length; j++) {
        const hit = tpslCheck(b, ent, j, TPSL_VARIANTS[r.variant].exit, r.slip!);
        if (hit === null) continue;
        if (hit === 'time') {
          db.prepare('UPDATE paper_trades SET exit_signal_date = ? WHERE id = ?').run(b[j].date, r.id);
        } else {
          db.prepare('UPDATE paper_trades SET exit_signal_date = ?, exit_date = ?, exit_price = ?, ret = ?, btc_exit = ? WHERE id = ?')
            .run(b[j].date, b[j].date, hit.px, netReturn(r.entry_price!, hit.px), btcOpen.get(b[j].date) ?? null, r.id);
          log.filledExits++;
        }
        break;
      }
    }
    // 2) 대기 중인 청산 체결
    for (const r of db.prepare('SELECT * FROM paper_trades WHERE exit_signal_date IS NOT NULL AND exit_price IS NULL').all() as PaperRow[]) {
      const b = firstBarAfter(bars(r.market), r.exit_signal_date!);
      if (!b) continue;
      const px = sellFill(b.open, r.slip!);
      db.prepare('UPDATE paper_trades SET exit_date = ?, exit_price = ?, ret = ?, btc_exit = ? WHERE id = ?').run(b.date, px, netReturn(r.entry_price!, px), btcOpen.get(b.date) ?? null, r.id);
      log.filledExits++;
    }

    // 3) 오늘(asOf) 종가 기준 신호 — 변형별로 하루 한 번만. 변형마다 시작일이 다를 수 있다(나중에 추가된 변형).
    migrateLegacyMeta(db);
    const due = PAPER_VARIANTS.filter((v) => (meta(db, `last_signal_date:${v}`) ?? '') < asOf);
    if (due.length === 0) {
      log.skipped = true;
    } else {
      for (const v of due) if (!meta(db, `start_date:${v}`)) setMeta(db, `start_date:${v}`, asOf);
      const now = new Date().toISOString();
      const bull = btcBullByDate(btc).get(asOf);
      const listed = db.prepare('SELECT market, warning FROM markets WHERE delisted_at IS NULL').all() as { market: string; warning: number }[];
      const openRows = db.prepare('SELECT * FROM paper_trades WHERE exit_signal_date IS NULL').all() as PaperRow[];
      // 익절·손절 변형: 기간 초과 청산이 다음 시가 체결 대기 중이면 아직 보유 (과거 가상매매와 같은 재진입 시점)
      const tpslHeld = new Set((db.prepare('SELECT variant, market FROM paper_trades WHERE exit_date IS NULL').all() as { variant: string; market: string }[]).map((r) => `${r.variant}:${r.market}`));
      const ins = db.prepare('INSERT INTO paper_trades (variant, market, signal_date, recorded_at, adv, slip, mcap, stake) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
      for (const { market, warning } of listed) {
        const b = bars(market);
        if (b.length === 0 || b[b.length - 1].date !== asOf) continue; // 오늘 봉 없음 (거래중단 등)
        const s = prepare(market, b);
        const i = b.length - 1;
        const insert = { run: (v: PaperVariant, m: string, d: string, at: string) => { const z = sizing(m, s.avgValue20[i]); ins.run(v, m, d, at, z.adv, z.slip, z.mcap, z.stake); } };
        for (const v of due) {
          if (isTpslVariant(v)) {
            if (!warning && !tpslHeld.has(`${v}:${market}`) && breakoutSignalArray(s, TPSL_VARIANTS[v].signal)[i]) {
              insert.run(v, market, asOf, now);
              log.newEntries++;
            }
            continue;
          }
          const p = VARIANT_PARAMS[v];
          const held = openRows.find((r) => r.variant === v && r.market === market);
          if (held) {
            // 체결된 포지션만 청산 판단 (체결 봉 종가부터)
            if (held.entry_date && held.entry_date <= asOf && exitSignal(s, i, p)) {
              db.prepare('UPDATE paper_trades SET exit_signal_date = ? WHERE id = ?').run(asOf, held.id);
              log.newExits++;
            }
          } else if (!warning && entrySignal(s, i, bull, v, p)) {
            insert.run(v, market, asOf, now);
            log.newEntries++;
          }
        }
      }
      for (const v of due) setMeta(db, `last_signal_date:${v}`, asOf);
    }
    db.exec('COMMIT');
    return log;
  } catch (e) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw e;
  } finally {
    db.close();
  }
}

export type PaperState = {
  startDate: Record<PaperVariant, string | null>;
  lastSignalDate: Record<PaperVariant, string | null>;
  asOf: string;
  rows: PaperRow[];
  lastClose: Map<string, number>;
  watch: Map<number, WatchEvent>;
};
export type WatchEvent = { kind: 'tp' | 'sl'; price: number; trade_at: string };

export function getPaperState(): PaperState {
  const db = openDb();
  try {
    const rows = db.prepare('SELECT * FROM paper_trades ORDER BY signal_date DESC, market').all() as PaperRow[];
    const asOf = (db.prepare('SELECT MAX(date) AS d FROM candles').get() as { d: string }).d;
    // 종목별 마지막 종가 (기준일 봉이 없는 거래중단·폐지 종목도 마지막 값으로 평가 — 거래 상세 화면과 같은 기준)
    const lastClose = new Map(
      (db.prepare('SELECT c.market, c.close FROM candles c JOIN (SELECT market, MAX(date) AS d FROM candles GROUP BY market) m ON c.market = m.market AND c.date = m.d').all() as { market: string; close: number }[]).map((r) => [r.market, r.close]),
    );
    const perVariant = (key: string, legacy: boolean) =>
      Object.fromEntries(PAPER_VARIANTS.map((v) => [v, meta(db, `${key}:${v}`) ?? (legacy && (v === 'regime' || v === 'noregime') ? meta(db, key) : undefined) ?? null])) as Record<PaperVariant, string | null>;
    const watch = new Map((db.prepare('SELECT paper_id, kind, price, trade_at FROM watch_events').all() as (WatchEvent & { paper_id: number })[]).map((w) => [w.paper_id, w]));
    return { startDate: perVariant('start_date', true), lastSignalDate: perVariant('last_signal_date', true), asOf, rows, lastClose, watch };
  } finally {
    db.close();
  }
}

/** 청산 완료된 가상매매 기록 → summarize()용 Trade (과거 가상매매와 같은 통계 함수 사용). */
export function closedPaperTrades(rows: PaperRow[], variant: PaperVariant): Trade[] {
  return rows
    .filter((r) => r.variant === variant && r.ret != null)
    .map((r) => ({
      market: r.market,
      signalDate: r.signal_date,
      entryDate: r.entry_date!,
      entryPrice: r.entry_price!,
      exitDate: r.exit_date!,
      exitPrice: r.exit_price!,
      ret: r.ret!,
      btcRet: r.btc_entry && r.btc_exit ? r.btc_exit / r.btc_entry - 1 : null,
      days: (Date.parse(r.exit_date!) - Date.parse(r.entry_date!)) / 86_400_000,
      open: false,
      adv: r.adv,
      slip: r.slip!,
    }));
}

/** 거래 상세 화면용: 실시간 가상매매 1건 + 실시간 감시 기록. */
export function getPaperRow(id: number): { row: PaperRow; watch: WatchEvent | null } | null {
  const db = openDb();
  try {
    const row = db.prepare('SELECT * FROM paper_trades WHERE id = ?').get(id) as PaperRow | undefined;
    if (!row) return null;
    const watch = (db.prepare('SELECT kind, price, trade_at FROM watch_events WHERE paper_id = ?').get(id) as WatchEvent | undefined) ?? null;
    return { row, watch };
  } finally {
    db.close();
  }
}
