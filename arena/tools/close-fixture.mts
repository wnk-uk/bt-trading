// Real-close check for the Java hour-close rules: bt's state right before one of its live closes (investors, earlier picks,
// open trades, cash after the close's sells, peak equity, recent losses), bt's technique stats, and what bt then did
// (picks saved, trades sold and bought at that close). Bars are not exported: the Java side reads its own stored 1h bars.
// Run from repo root: node arena/tools/close-fixture.mts 2026-12-04T16:00Z [more bars...] -> arena/phase0/logs/close-<bar>.json
import { writeFileSync, mkdirSync } from 'node:fs';
import { openDb } from '../../lib/db.mts';
import { CAPITAL, MEMORY_DAYS, loadInvestors } from '../../lib/investors.mts';
import type { LiveTrade } from '../../lib/live.mts';

const db = openDb();
mkdirSync('arena/phase0/logs', { recursive: true });
const stats = (db.prepare('SELECT key, weekly FROM technique_stats_v2').all() as { key: string; weekly: string }[])
  .map((r) => ({ key: r.key, weekly: (JSON.parse(r.weekly) as number[][]).map(([w, n, k, s]) => [w, n, k, String(s)]) }));
const version = (db.prepare('SELECT MIN(version) v FROM technique_stats_v2').get() as { v: string }).v;
const trades = db.prepare('SELECT * FROM league_trades ORDER BY id').all() as LiveTrade[];
const picks = db.prepare('SELECT * FROM league_picks ORDER BY date').all() as { date: string; investor_id: number; techs: string }[];
const equity = db.prepare('SELECT * FROM league_equity').all() as { at: string; investor_id: number; equity: number }[];
const invs = loadInvestors(db).filter((x) => !x.retired);
db.close();

for (const bar of process.argv.slice(2)) {
  const tradeDate = new Date(Date.parse(bar) + 3_600_000).toISOString().slice(0, 13) + ':00Z';
  const bought = trades.filter((t) => t.signal_date === bar);
  if (!bought.length) throw new Error(`no buys at close ${bar}`);
  const T = bought[0].entry_at; // the close's `now`: every sell and buy of that close carries it
  const since = new Date(Date.parse(T) - MEMORY_DAYS * 86_400_000).toISOString();
  const out = {
    bar, tradeDate, at: T, statsVersion: version, stats,
    investors: invs.map((inv) => {
      const mine = trades.filter((t) => t.investor_id === inv.id);
      const prev = picks.filter((p) => p.investor_id === inv.id && p.date < tradeDate).at(-1) ?? null;
      const saved = picks.find((p) => p.investor_id === inv.id && p.date === tradeDate) ?? null;
      const before = mine.filter((t) => t.entry_at < T);
      const pnl = new Map<string, number>();
      for (const t of before) if (t.exit_at && t.exit_at >= since && t.exit_at < T) pnl.set(t.tech, (pnl.get(t.tech) ?? 0) + (t.value! - t.stake));
      return {
        id: inv.id, judgment: inv.judgment,
        prevPick: prev && { date: prev.date, keys: JSON.parse(prev.techs) },
        savedPick: saved && JSON.parse(saved.techs),
        open: before.filter((t) => t.exit_at == null || t.exit_at >= T)
          .map((t) => ({ id: t.id, market: t.market, tech: t.tech, exit: JSON.parse(t.exit), entryBar: t.entry_bar, basePrice: String(t.base_price), qty: String(t.qty), slip: t.slip })),
        cashAfterSells: String(CAPITAL - before.reduce((a, t) => a + t.stake, 0) + before.filter((t) => t.exit_at && t.exit_at <= T).reduce((a, t) => a + t.value!, 0)),
        peak: String(Math.max(CAPITAL, ...equity.filter((e) => e.investor_id === inv.id && e.at < T).map((e) => e.equity))),
        lost: [...pnl].filter(([, v]) => v < 0).map(([k]) => k),
        sold: mine.filter((t) => t.exit_at === T).map((t) => ({ id: t.id, market: t.market, reason: t.reason, quote: String(t.exit_price! / (1 - t.slip)) })),
        bought: mine.filter((t) => t.entry_at === T).map((t) => ({ market: t.market, tech: t.tech, stake: String(t.stake), quote: String(t.base_price), slip: t.slip, tp: t.tp_px && String(t.tp_px), sl: t.sl_px && String(t.sl_px) })),
      };
    }),
  };
  const file = `arena/phase0/logs/close-${bar.replace(/:/g, '')}.json`;
  writeFileSync(file, JSON.stringify(out));
  console.log(file, 'at', T, 'investors', out.investors.length, 'open', out.investors.reduce((a, i) => a + i.open.length, 0),
    'sold', out.investors.reduce((a, i) => a + i.sold.length, 0), 'bought', out.investors.reduce((a, i) => a + i.bought.length, 0),
    'fresh picks', out.investors.filter((i) => i.savedPick).length);
}
