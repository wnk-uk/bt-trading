// Parity fixture for the Java technique-stats port: the same 5 markets × 2,500 1-hour bars as signal-fixture.mts,
// bt's BTC 280-day flag per bar, and bt's stats (all / last 90 days / last 30 days / weekly) for all 2,108 catalog techniques.
// Run from repo root: node arena/tools/technique-fixture.mts  -> arena/app/src/test/resources/techniques-bt.json.gz
import { gzipSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';
import { openDb } from '../../lib/db.mts';
import { getBars1h } from '../../lib/candles1h.mts';
import { prepare1h, loadUniverse1h } from '../../lib/universe1h.mts';
import { ctxOf } from '../../lib/signals.mts';
import { CATALOG, techKey, detector, signalArray, simulateInvestor, addDays } from '../../lib/investors.mts';

const MARKETS = ['KRW-AXL', 'KRW-BTC', 'KRW-CAP', 'KRW-PIEVERSE', 'KRW-XRP']; // market order = bt universe order (sorted)
const CUTOFF = '2026-12-01T00:00Z', N = 2500;
const db = openDb();
const bull = loadUniverse1h().bull;
const series = MARKETS.map((m) => prepare1h(m, getBars1h(db, m).filter((b) => b.date < CUTOFF).slice(-N)));
db.close();

// same computation as refreshTechniqueStats, on these series only, with raw (unrounded) weekly sums
const asOf = series.find((s) => s.market === 'KRW-BTC')!.bars.at(-1)!.date;
const testFrom = addDays(asOf, -90), recentFrom = addDays(asOf, -30);
const weekOf = (date: string) => Math.floor(Date.parse(date) / 86_400_000 / 7);
const acc = CATALOG.map(() => ({ all: [] as number[], test: [] as number[], recent: [] as number[], weekly: new Map<number, [number, number, number]>() }));
const samples: Record<string, [string, number, number, number, string, boolean][]> = {};
const SAMPLE = new Set(['box-breakout|tp0.05sl0.03|any', 'ma5-20-cross|hold12h|bull', 'rsi-rebound|ma20|any']);
for (const s of series) {
  const x = ctxOf(s), det = detector(s, x);
  const idx = new Map(s.bars.map((b, i) => [b.date, i]));
  CATALOG.forEach((t, k) => {
    const sig = signalArray(x, t.signal, t.btc, bull, det);
    const a = acc[k];
    for (const tr of simulateInvestor(s, sig, t.exit, new Map(), 0)) {
      const key = techKey(t);
      if (SAMPLE.has(key)) (samples[key] ??= []).push([s.market, idx.get(tr.signalDate)!, idx.get(tr.entryDate)!, idx.get(tr.exitDate)!, String(tr.ret), tr.open]);
      if (tr.open) continue;
      a.all.push(tr.ret);
      if (tr.signalDate >= testFrom) a.test.push(tr.ret);
      if (tr.signalDate >= recentFrom) a.recent.push(tr.ret);
      const w = weekOf(tr.exitDate), cell = a.weekly.get(w) ?? [0, 0, 0];
      cell[0]++; if (tr.ret > 0) cell[1]++; cell[2] += tr.ret;
      a.weekly.set(w, cell);
    }
  });
}
const str = (v: number | undefined) => (v == null ? null : String(v));
function agg(rets: number[]) {
  const n = rets.length;
  if (!n) return [0, null, null, null];
  const s = [...rets].sort((a, b) => a - b), keep = s.slice(0, n - Math.floor(n * 0.01));
  return [n, str(rets.filter((x) => x > 0).length / n), str(rets.reduce((a, b) => a + b, 0) / n), str(keep.reduce((a, b) => a + b, 0) / keep.length)];
}
const stats = CATALOG.map((t, k) => ({
  key: techKey(t),
  all: agg(acc[k].all), test: agg(acc[k].test).slice(0, 3), recent: agg(acc[k].recent).slice(0, 3),
  weekly: [...acc[k].weekly].sort((p, q) => p[0] - q[0]).map(([w, c]) => [w, c[0], c[1], String(c[2])]),
}));
const out = {
  asOf, testFrom, recentFrom,
  markets: series.map((s) => ({
    market: s.market,
    bars: s.bars.map((b) => [b.date, String(b.open), String(b.high), String(b.low), String(b.close), String(b.value)]),
    bull: s.bars.map((b) => bull.get(b.date) ?? null),
  })),
  stats, samples,
};
writeFileSync('arena/app/src/test/resources/techniques-bt.json.gz', gzipSync(JSON.stringify(out)));
console.log('asOf', asOf, 'techniques', stats.length, 'with trades', stats.filter((s) => (s.all[0] as number) > 0).length,
  'closed trades', stats.reduce((a, s) => a + (s.all[0] as number), 0), 'samples', Object.entries(samples).map(([k, v]) => `${k}:${v.length}`).join(' '));
