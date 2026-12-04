import type { DatabaseSync } from 'node:sqlite';
import { openDb } from './db.mts';
import { loadUniverse1h } from './universe1h.mts';
import { currentHour, hourKey } from './candles1h.mts';
import { COST, exitSignal, slipFor } from './strategy.mts';
import { ctxOf, SIGNALS } from './signals.mts';
import { tickers, krwMarkets } from './upbit.mts';
import {
  CAPITAL, MIN_ORDER, TPSL_MAX_HOURS, choose, LIQ_BIG, LIQ_SMALL, PUMP_LIMIT, BTC_DROP, PAUSE_DD, MEMORY_DAYS, CONFIRM_BARS, detector, getLeagueStart, loadInvestors, loadTechniqueStats, prefixer, signalArray,
  type Account, type AcctTrade, type InvestorExit, type Pick,
} from './investors.mts';

// 실시간 매매 엔진 (2026-11-30 사용자: 종가 가정 대신 초·분 단위 실시간 체결, 매수는 1시간봉마다).
//   ① 매시 정각 1시간봉 마감 직후: 수집 → 마감 기준 매도(보유 시간 끝·20시간선 이탈) → 주기가 된 투자자는 기법 다시 고르기 → 마감 봉 신호 종목을 그 순간 업비트 현재가로 매수
//   ② 장중: 업비트 웹소켓 체결가로 익절(지정가 = 목표가) / 손절(시장가 = 체결가 − 슬리피지)을 바로 기록
//   ③ 매시간 투자자별 평가액 기록, 현재가는 1분마다 저장 → 화면의 실시간 계좌는 이 기록으로 계산 (일봉 가정 없음)
//   주문은 내지 않는다 (가상 체결). 실주문 연결은 lib/real.mts.

export type LiveTrade = {
  id: number; investor_id: number; market: string; tech: string; exit: string; // exit = JSON InvestorExit
  signal_date: string; entry_bar: string; entry_at: string; base_price: number; entry_price: number; qty: number; stake: number;
  tp_px: number | null; sl_px: number | null; slip: number;
  exit_at: string | null; exit_price: number | null; value: number | null; reason: string | null;
};

export function ensureLive(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS league_trades (
      id INTEGER PRIMARY KEY, investor_id INTEGER NOT NULL, market TEXT NOT NULL,
      tech TEXT NOT NULL, exit TEXT NOT NULL,           -- 쓴 기법(techKey), 매도 규칙(JSON)
      signal_date TEXT NOT NULL,                        -- 신호를 낸 1시간봉
      entry_bar TEXT NOT NULL,                          -- 산 시각의 1시간봉 (보유 시간 계산)
      entry_at TEXT NOT NULL,                           -- 실제 매수 시각 (ISO)
      base_price REAL NOT NULL,                         -- 매수 순간 현재가 (익절·손절 기준)
      entry_price REAL NOT NULL,                        -- 체결가 (슬리피지 반영)
      qty REAL NOT NULL, stake REAL NOT NULL,           -- 수량, 넣은 돈 (수수료 포함)
      tp_px REAL, sl_px REAL, slip REAL NOT NULL,
      exit_at TEXT, exit_price REAL, value REAL, reason TEXT
    );
    CREATE INDEX IF NOT EXISTS league_trades_open ON league_trades (exit_at, market);
    CREATE TABLE IF NOT EXISTS league_picks (date TEXT NOT NULL, investor_id INTEGER NOT NULL, techs TEXT NOT NULL, PRIMARY KEY (date, investor_id));
    CREATE TABLE IF NOT EXISTS league_equity (at TEXT NOT NULL, investor_id INTEGER NOT NULL, equity REAL NOT NULL, PRIMARY KEY (at, investor_id));
    CREATE TABLE IF NOT EXISTS live_prices (market TEXT PRIMARY KEY, price REAL NOT NULL, at TEXT NOT NULL);
  `);
}

const meta = (db: DatabaseSync, key: string) => (db.prepare('SELECT value FROM paper_meta WHERE key = ?').get(key) as { value: string } | undefined)?.value;
const setMeta = (db: DatabaseSync, key: string, value: string) =>
  db.prepare('INSERT INTO paper_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
const fee = COST.fee;
/** 매매 시작일(KST 날짜)의 0시를 1시간봉 키(UTC)로. 예: 2026-11-30 → 2026-11-29T15:00Z */
export const kstStartKey = (date: string) => new Date(Date.parse(`${date}T00:00:00+09:00`)).toISOString().slice(0, 13) + ':00Z';

function sellRow(db: DatabaseSync, t: LiveTrade, px: number, reason: string, at: string) {
  const value = t.qty * px * (1 - fee);
  db.prepare('UPDATE league_trades SET exit_at = ?, exit_price = ?, value = ?, reason = ? WHERE id = ? AND exit_at IS NULL').run(at, px, value, reason, t.id);
}
function savePrices(db: DatabaseSync, prices: Map<string, number>, at: string) {
  const up = db.prepare('INSERT INTO live_prices (market, price, at) VALUES (?, ?, ?) ON CONFLICT(market) DO UPDATE SET price = excluded.price, at = excluded.at');
  for (const [m, p] of prices) up.run(m, p, at);
}

export type CloseLog = { skipped?: string; barDate?: string; sells: number; buys: number; picks: number; ms: number };

/**
 * 1시간봉 마감 처리 (매시 한 번, 같은 마감 봉은 다시 처리하지 않음). DB에 직전 1시간봉이 들어온 뒤 호출.
 * 판단·신호는 마감 봉까지의 데이터로, 체결은 지금 업비트 현재가로.
 */
export async function hourClose(path?: string): Promise<CloseLog> {
  const t0 = Date.now();
  const log: CloseLog = { sells: 0, buys: 0, picks: 0, ms: 0 };
  const db = openDb(path);
  try {
    ensureLive(db);
    const tradeDate = currentHour(); // 지금 진행 중인 1시간봉 = 이번에 산 거래의 entry_bar
    const want = hourKey(Date.now() - 3_600_000);
    const barDate = (db.prepare("SELECT MAX(date) AS d FROM candles_1h WHERE market = 'KRW-BTC'").get() as { d: string | null }).d;
    if (barDate !== want) return { ...log, skipped: `마감 봉 ${want}이 아직 수집 안 됨 (DB ${barDate})`, ms: Date.now() - t0 };
    if (meta(db, 'live_last_close') === barDate) return { ...log, skipped: `${barDate} 마감은 이미 처리함`, ms: Date.now() - t0 };
    const leagueStart = getLeagueStart(db);
    if (leagueStart && tradeDate < kstStartKey(leagueStart)) return { ...log, skipped: `매매 시작일 ${leagueStart} 전`, ms: Date.now() - t0 };

    const invs = loadInvestors(db).filter((x) => !x.retired && 'metric' in x.judgment);
    const u = loadUniverse1h();
    const stats = loadTechniqueStats();
    const perf = prefixer(stats);
    const byMarket = new Map(u.series.map((s) => [s.market, s]));
    const ctxCache = new Map<string, { x: ReturnType<typeof ctxOf>; det: ReturnType<typeof detector> }>();
    const ctx = (m: string) => {
      let c = ctxCache.get(m);
      if (!c) { const s = byMarket.get(m)!; const x = ctxOf(s); c = { x, det: detector(s, x) }; ctxCache.set(m, c); }
      return c;
    };

    // 1) 투자자별 기법 고르기 + 마감 봉 신호
    const picks = new Map<number, Pick>();
    const cands = new Map<number, { market: string; rank: number; tech: string; exit: InvestorExit; adv: number }[]>();
    const sigMemo = new Map<string, string[]>(); // `${signal}|${btc}` → 마감 봉에 신호 난 종목
    const signalsOn = (signal: string, btc: 'bull' | 'any') => {
      const key = `${signal}|${btc}`;
      if (!sigMemo.has(key)) {
        const hit: string[] = [];
        for (const s of u.series) {
          const i = s.bars.length - 1;
          if (s.bars.length < 30 || s.bars[i].date !== barDate) continue;
          const { x, det } = ctx(s.market);
          if (signalArray(x, signal, btc, u.bull, det)[i]) hit.push(s.market);
        }
        sigMemo.set(key, hit);
      }
      return sigMemo.get(key)!;
    };
    // 투자자마다 다시 고르는 주기(매일·매주)가 되면 새로 고르고, 아니면 지난번 고른 기법을 그대로
    const lastPick = new Map((db.prepare('SELECT p.investor_id, p.date, p.techs FROM league_picks p JOIN (SELECT investor_id, MAX(date) d FROM league_picks GROUP BY investor_id) m ON m.investor_id = p.investor_id AND m.d = p.date').all() as { investor_id: number; date: string; techs: string }[]).map((r) => [r.investor_id, r]));
    const byKey = new Map(stats.map((st, k) => [st.key, k]));
    const fresh = new Set<number>();
    // memory 판단: 자기가 최근 MEMORY_DAYS일 실제로 써서 손해 본(실현 손익 합 < 0) 기법
    const since = new Date(Date.now() - MEMORY_DAYS * 86_400_000).toISOString();
    const lost = new Map<number, Set<string>>();
    for (const r of db.prepare('SELECT investor_id, tech, SUM(value - stake) pnl FROM league_trades WHERE exit_at >= ? GROUP BY investor_id, tech').all(since) as { investor_id: number; tech: string; pnl: number }[])
      if (r.pnl < 0) (lost.get(r.investor_id) ?? lost.set(r.investor_id, new Set()).get(r.investor_id)!).add(r.tech);
    for (const inv of invs) {
      const prev = lastPick.get(inv.id);
      const due = !prev || (Date.parse(tradeDate) - Date.parse(prev.date)) / 86_400_000 >= inv.judgment.every;
      const ch = due ? choose(inv.judgment, stats, perf, tradeDate, lost.get(inv.id))
        : (JSON.parse(prev!.techs) as string[]).map((k) => byKey.get(k)).filter((k): k is number => k != null).map((k) => ({ k, n: stats[k].n, win: stats[k].win ?? 0, mean: stats[k].mean ?? 0 }));
      if (due) fresh.add(inv.id);
      const pick: Pick = { from: due ? tradeDate : prev!.date, techs: ch.map((c) => ({ key: stats[c.k].key, tech: stats[c.k].tech, n: c.n, win: c.win, mean: c.mean })) };
      picks.set(inv.id, pick);
      const list: { market: string; rank: number; tech: string; exit: InvestorExit; adv: number }[] = [];
      pick.techs.forEach((t, rank) => {
        for (const m of signalsOn(t.tech.signal, t.tech.btc)) {
          const s = byMarket.get(m)!;
          list.push({ market: m, rank, tech: t.key, exit: t.tech.exit, adv: s.avgValue20[s.bars.length - 1] ?? 0 });
        }
      });
      list.sort((a, b) => a.rank - b.rank || b.adv - a.adv);
      cands.set(inv.id, list);
    }

    // 2) 현재가
    const open = db.prepare('SELECT * FROM league_trades WHERE exit_at IS NULL').all() as LiveTrade[];
    // 상장 폐지된 종목은 현재가 요청에서 뺀다 (하나라도 섞이면 업비트가 요청 전체를 404로 거절 — 2026-11-30 KRW-BLUR로 마감 처리가 4일 멈춤)
    const listed = new Set((await krwMarkets()).map((m) => m.market));
    const need = [...new Set([...open.map((t) => t.market), ...[...cands.values()].flatMap((l) => l.map((c) => c.market))])].filter((m) => listed.has(m));
    const tk = await tickers(need);
    const now = new Date().toISOString();
    const price = new Map([...tk].map(([m, t]) => [m, t.trade_price]));

    db.exec('BEGIN IMMEDIATE');
    savePrices(db, price, now);
    // 3) 마감 기준 매도: 보유 시간 끝 / 익절·손절 기법의 최대 보유 시간 / 종가가 20시간선 아래
    const soldToday = new Map<number, Set<string>>();
    for (const t of open) {
      if (!listed.has(t.market)) { // 상장 폐지: 더 거래할 수 없으므로 마지막 1시간봉 종가로 정리
        const last = byMarket.get(t.market)?.bars.at(-1);
        sellRow(db, t, (last?.close ?? t.base_price) * (1 - t.slip), `상장 폐지 — 마지막 1시간봉(${last?.date ?? '없음'}) 종가로 정리`, now);
        (soldToday.get(t.investor_id) ?? soldToday.set(t.investor_id, new Set()).get(t.investor_id)!).add(t.market);
        log.sells++;
        continue;
      }
      const exit = JSON.parse(t.exit) as InvestorExit, s = byMarket.get(t.market), p = price.get(t.market);
      if (!s || p == null) continue;
      const held = (Date.parse(barDate) - Date.parse(t.entry_bar)) / 3_600_000; // 산 봉부터 마감 봉까지 시간
      const j = s.bars.length - 1;
      const reason = exit.kind === 'hold' && held >= exit.hours ? `${exit.hours}시간 보유 끝`
        : exit.kind === 'tpsl' && held >= TPSL_MAX_HOURS ? `${TPSL_MAX_HOURS}시간 지나 정리`
        : exit.kind === 'ma20' && s.bars[j].date === barDate && exitSignal(s, j) ? '종가가 20시간선 아래' : null;
      if (!reason) continue;
      sellRow(db, t, p * (1 - t.slip), reason, now);
      (soldToday.get(t.investor_id) ?? soldToday.set(t.investor_id, new Set()).get(t.investor_id)!).add(t.market);
      log.sells++;
    }
    // 4) 매수: 투자자별 현금·평가액 + 판단 방식의 매수 조건(종목·시점·돈 관리)
    const all = db.prepare('SELECT * FROM league_trades').all() as LiveTrade[];
    const kstHour = new Date(Date.parse(tradeDate) + 9 * 3_600_000).getUTCHours();
    const ret24 = (s: { bars: { close: number }[] }) => { const n = s.bars.length; return n > 24 ? s.bars[n - 1].close / s.bars[n - 25].close - 1 : 0; };
    const btc = byMarket.get('KRW-BTC'), btc24 = btc ? ret24(btc) : 0;
    const peak = new Map((db.prepare('SELECT investor_id, MAX(equity) m FROM league_equity GROUP BY investor_id').all() as { investor_id: number; m: number }[]).map((r) => [r.investor_id, Math.max(CAPITAL, r.m)]));
    const recentSignals = new Map<string, Set<string>>(); // 종목 → 최근 CONFIRM_BARS봉 안에 뜬 신호들
    const confirmed = (m: string, main: string) => {
      if (!recentSignals.has(m)) {
        const s = byMarket.get(m)!, { det } = ctx(m), n = s.bars.length, hit = new Set<string>();
        for (const sg of SIGNALS) { const a = det(sg.key); for (let i = Math.max(0, n - CONFIRM_BARS); i < n; i++) if (a[i]) { hit.add(sg.key); break; } }
        recentSignals.set(m, hit);
      }
      return [...recentSignals.get(m)!].some((k) => k !== main);
    };
    const ins = db.prepare(`INSERT INTO league_trades (investor_id, market, tech, exit, signal_date, entry_bar, entry_at, base_price, entry_price, qty, stake, tp_px, sl_px, slip)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const savePick = db.prepare('INSERT OR REPLACE INTO league_picks (date, investor_id, techs) VALUES (?, ?, ?)');
    for (const inv of invs) {
      if (fresh.has(inv.id)) { savePick.run(tradeDate, inv.id, JSON.stringify(picks.get(inv.id)!.techs.map((t) => t.key))); log.picks++; }
      const mine = all.filter((t) => t.investor_id === inv.id);
      const held = mine.filter((t) => t.exit_at == null);
      let cash = CAPITAL - mine.reduce((a, t) => a + t.stake, 0) + mine.reduce((a, t) => a + (t.value ?? 0), 0);
      const equity = cash + held.reduce((a, t) => a + t.qty * (price.get(t.market) ?? t.base_price), 0);
      const holding = new Set(held.map((t) => t.market)), sold = soldToday.get(inv.id) ?? new Set();
      const j = inv.judgment;
      if (j.hours === 'day' && !(kstHour >= 9 && kstHour < 21)) continue;
      if (j.hours === 'night' && kstHour >= 9 && kstHour < 21) continue;
      if (j.btcTrend === 'notDown' && btc24 <= BTC_DROP) continue;
      if (j.pause === 'yes' && equity / (peak.get(inv.id) ?? CAPITAL) - 1 <= PAUSE_DD) continue;
      let slots = j.slots - held.length;
      for (const c of cands.get(inv.id)!) {
        if (slots <= 0) break;
        if (holding.has(c.market) || sold.has(c.market)) continue;
        if (j.liq === 'big' && c.adv < LIQ_BIG) continue;
        if (j.liq === 'small' && c.adv >= LIQ_SMALL) continue;
        if (j.pumped === 'avoid' && ret24(byMarket.get(c.market)!) > PUMP_LIMIT) continue;
        if (j.confirm === 'yes' && !confirmed(c.market, c.tech.split('|')[0])) continue;
        const p = price.get(c.market);
        if (p == null) continue;
        const stake = Math.min(cash, equity / j.slots);
        if (stake < MIN_ORDER) break;
        const slip = slipFor(c.adv), fill = p * (1 + slip);
        const tp = c.exit.kind === 'tpsl' ? p * (1 + c.exit.tp) : null, sl = c.exit.kind === 'tpsl' ? p * (1 - c.exit.sl) : null;
        ins.run(inv.id, c.market, c.tech, JSON.stringify(c.exit), barDate, tradeDate, now, p, fill, stake / (fill * (1 + fee)), stake, tp, sl, slip);
        cash -= stake; slots--; holding.add(c.market); log.buys++;
      }
    }
    setMeta(db, 'live_last_close', barDate);
    db.exec('COMMIT');
    snapshotEquity(db, now);
    return { ...log, barDate, ms: Date.now() - t0 };
  } catch (e) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw e;
  } finally {
    db.close();
  }
}

/** 장중 체결가 하나로 익절·손절 판정 (웹소켓). 익절 = 목표가 지정가, 손절 = 체결가에 시장가 매도(슬리피지). 처리한 건수 반환. */
export function onTick(db: DatabaseSync, market: string, px: number, at: string, open: LiveTrade[]): LiveTrade[] {
  const done: LiveTrade[] = [];
  for (const t of open) {
    if (t.market !== market || t.tp_px == null || t.sl_px == null) continue;
    if (px <= t.sl_px) { sellRow(db, t, px * (1 - t.slip), '손절선 도달 (손절)', at); done.push(t); }
    else if (px >= t.tp_px) { sellRow(db, t, t.tp_px, '목표 이익 도달 (익절)', at); done.push(t); }
  }
  return done;
}

export const openTpsl = (db: DatabaseSync) => { ensureLive(db); return db.prepare('SELECT * FROM league_trades WHERE exit_at IS NULL AND tp_px IS NOT NULL').all() as LiveTrade[]; };
export const openMarkets = (db: DatabaseSync) => { ensureLive(db); return (db.prepare('SELECT DISTINCT market FROM league_trades WHERE exit_at IS NULL').all() as { market: string }[]).map((r) => r.market); };
export { savePrices };

/** 투자자별 평가액 기록 (현재가 = live_prices, 없으면 매수가). */
export function snapshotEquity(db: DatabaseSync, at: string) {
  ensureLive(db);
  const prices = new Map((db.prepare('SELECT market, price FROM live_prices').all() as { market: string; price: number }[]).map((r) => [r.market, r.price]));
  const ids = (db.prepare('SELECT id FROM investors WHERE retired IS NULL').all() as { id: number }[]).map((r) => r.id);
  const trades = db.prepare('SELECT * FROM league_trades').all() as LiveTrade[];
  const ins = db.prepare('INSERT OR REPLACE INTO league_equity (at, investor_id, equity) VALUES (?, ?, ?)');
  db.exec('BEGIN');
  for (const id of ids) {
    const mine = trades.filter((t) => t.investor_id === id);
    const eq = CAPITAL - mine.reduce((a, t) => a + t.stake, 0) + mine.reduce((a, t) => a + (t.value ?? 0), 0)
      + mine.filter((t) => t.exit_at == null).reduce((a, t) => a + t.qty * (prices.get(t.market) ?? t.base_price) * (1 - fee), 0);
    ins.run(at, id, eq);
  }
  db.exec('COMMIT');
}

// ── 화면용: DB 기록으로 실시간 계좌 ─────────────────────────

export function loadLiveAccounts(start: (id: number) => string): { accounts: Map<number, Account>; picks: Map<number, { date: string; keys: string[] }[]>; priceAt: string | null } {
  const db = openDb();
  try {
    ensureLive(db);
    const prices = db.prepare('SELECT market, price, at FROM live_prices').all() as { market: string; price: number; at: string }[];
    const px = new Map(prices.map((r) => [r.market, r.price]));
    const trades = db.prepare('SELECT * FROM league_trades ORDER BY entry_at DESC, id DESC').all() as LiveTrade[];
    const eq = db.prepare('SELECT * FROM league_equity ORDER BY at').all() as { at: string; investor_id: number; equity: number }[];
    const pk = db.prepare('SELECT * FROM league_picks ORDER BY date').all() as { date: string; investor_id: number; techs: string }[];
    const ids = new Set([...trades.map((t) => t.investor_id), ...eq.map((e) => e.investor_id)]);
    const accounts = new Map<number, Account>();
    for (const id of ids) {
      const st = start(id);
      const mine = trades.filter((t) => t.investor_id === id && t.entry_bar >= kstStartKey(st));
      const at: AcctTrade[] = mine.map((t) => {
        const value = t.value ?? t.qty * (px.get(t.market) ?? t.base_price) * (1 - t.slip) * (1 - fee);
        return {
          market: t.market, signalDate: t.signal_date, entryDate: t.entry_at.replace('T', ' ').slice(0, 16), entryPrice: t.entry_price,
          exitDate: t.exit_at ? t.exit_at.replace('T', ' ').slice(0, 16) : null, exitPrice: t.exit_price, stake: t.stake, value, ret: value / t.stake - 1,
          reason: t.reason ?? '보유 중', tech: t.tech,
        };
      });
      const cash = CAPITAL - mine.reduce((a, t) => a + t.stake, 0) + mine.reduce((a, t) => a + (t.value ?? 0), 0);
      const equity = cash + at.filter((t) => !t.exitDate).reduce((a, t) => a + t.value, 0);
      const curve = eq.filter((e) => e.investor_id === id && e.at >= kstStartKey(st)).map((e) => ({ date: e.at.slice(0, 16).replace('T', ' '), v: e.equity }));
      let peak = CAPITAL, mdd = 0;
      for (const p of [...curve.map((c) => c.v), equity]) { peak = Math.max(peak, p); mdd = Math.min(mdd, p / peak - 1); }
      const rets = at.filter((t) => t.exitDate).map((t) => t.ret).sort((a, b) => a - b);
      const n = rets.length, keep = rets.slice(0, n - Math.floor(n * 0.01));
      accounts.set(id, {
        start: st, equity, cash, ret: equity / CAPITAL - 1, mdd, trades: at, curve,
        closed: n ? { n, win: rets.filter((r) => r > 0).length / n, mean: rets.reduce((a, b) => a + b, 0) / n, trim: keep.reduce((a, b) => a + b, 0) / keep.length } : { n: 0, win: 0, mean: 0, trim: 0 },
      });
    }
    const picks = new Map<number, { date: string; keys: string[] }[]>();
    for (const p of pk) (picks.get(p.investor_id) ?? picks.set(p.investor_id, []).get(p.investor_id)!).push({ date: p.date, keys: JSON.parse(p.techs) });
    return { accounts, picks, priceAt: prices.reduce<string | null>((a, r) => (!a || r.at > a ? r.at : a), null) };
  } finally {
    db.close();
  }
}

export const emptyAccount = (start: string): Account => ({ start, equity: CAPITAL, cash: CAPITAL, ret: 0, mdd: 0, trades: [], curve: [], closed: { n: 0, win: 0, mean: 0, trim: 0 } });
