// Parity fixture for the Java investor port: bt's first-generation judgments (gen0 via the live investors table),
// its random generator, and bt `choose` results for every first-generation investor at several hours, reading the weekly
// technique stats of techniques-bt.json.gz (so both sides read the exact same stats).
// Run from repo root after technique-fixture.mts: node arena/tools/choose-fixture.mts -> arena/app/src/test/resources/choose-bt.json.gz
import { gunzipSync, gzipSync } from 'node:zlib';
import { readFileSync, writeFileSync } from 'node:fs';
import { openDb } from '../../lib/db.mts';
import { CATALOG, techKey, choose, prefixer, loadInvestors, J_DIMS, type Judgment, type TechniqueStat } from '../../lib/investors.mts';

const tech = JSON.parse(gunzipSync(readFileSync('arena/app/src/test/resources/techniques-bt.json.gz')).toString()) as {
  asOf: string; stats: { key: string; weekly: [number, number, number, string][] }[];
};
const byKey = new Map(tech.stats.map((s) => [s.key, s]));
// same shape bt's engine reads (catalog order); only weekly matters to choose
const stats: TechniqueStat[] = CATALOG.map((t) => {
  const s = byKey.get(techKey(t))!;
  return { key: s.key, tech: t, n: 0, win: null, mean: null, trim: null, test_n: 0, test_win: null, test_mean: null, recent_n: 0, recent_win: null, recent_mean: null,
    weekly: s.weekly.map(([w, n, k, r]) => [w, n, k, Number(r)] as [number, number, number, number]) };
});
const perf = prefixer(stats);

const db = openDb();
const investors = loadInvestors(db).filter((x) => x.generation === 1).map((x) => x.judgment);
db.close();

// the generator bt uses for gen0 (seed 1) and evolution (seed generation + 1)
function rng(seed: number) {
  let a = seed * 2654435761 >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const rngSamples = [1, 2, 7, 1000].map((seed) => { const r = rng(seed); return { seed, values: Array.from({ length: 50 }, () => String(r())) }; });

// hours spread over the stats period, incl. week boundaries (Thursday 00:00 UTC) and late hours
const asOfMs = Date.parse(tech.asOf);
const HOURS = [0, 1, 23, 24 * 3 + 5, 24 * 7, 24 * 10 + 13, 24 * 14 + 1, 24 * 21, 24 * 30 + 7, 24 * 45, 24 * 60 + 23, 24 * 80 + 11, 24 * 100]
  .map((h) => new Date(asOfMs + 3_600_000 - h * 3_600_000).toISOString().slice(0, 13) + ':00Z');
const weekStart = (() => { const w = Math.floor(asOfMs / 86_400_000 / 7) * 7 * 86_400_000; return [w, w - 3_600_000, w - 7 * 86_400_000].map((ms) => new Date(ms).toISOString().slice(0, 13) + ':00Z'); })();
const dates = [...HOURS, ...weekStart];

const row = (c: { k: number; n: number; win: number; mean: number }) => [c.k, String(c.n), String(c.win), String(c.mean)];
const cases: { inv: number; date: string; exclude: string[]; out: unknown[] }[] = [];
investors.forEach((j, inv) => {
  for (const date of dates) {
    const out = choose(j, stats, perf, date);
    cases.push({ inv, date, exclude: [], out: out.map(row) });
    // the memory judgment drops techniques the investor lost on: exclude what it would pick (and one unrelated key)
    if (j.memory === 'yes' && out.length) {
      const exclude = [...out.map((c) => stats[c.k].key), stats[0].key];
      cases.push({ inv, date, exclude, out: choose(j, stats, perf, date, new Set(exclude)).map(row) });
    }
  }
});
// wide pick (bt's context/roundtable ask for many): every candidate's order
const wide = ({ ...investors[0], topK: 100_000 } as unknown) as Judgment;
const wideOut = dates.slice(0, 4).map((date) => ({ date, out: choose(wide, stats, perf, date).map(row) }));

writeFileSync('arena/app/src/test/resources/choose-bt.json.gz', gzipSync(JSON.stringify({ dims: J_DIMS, investors, rng: rngSamples, cases, wide: { judgment: wide, results: wideOut } })));
console.log('investors', investors.length, 'dates', dates.length, 'cases', cases.length, 'nonempty', cases.filter((c) => c.out.length).length,
  'excluded cases', cases.filter((c) => c.exclude.length).length, 'wide', wideOut.map((w) => w.out.length).join(','));
