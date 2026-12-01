// Parity fixture for the Java signal port: bars (shortest round-trip number strings) + every signal bt detects on them.
// Run from repo root: node arena/tools/signal-fixture.mts  -> arena/app/src/test/resources/signals-bt.json.gz
import { gzipSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';
import { openDb } from '../../lib/db.mts';
import { getBars1h } from '../../lib/candles1h.mts';
import { prepare1h } from '../../lib/universe1h.mts';
import { ctxOf, SIGNALS } from '../../lib/signals.mts';

const MARKETS = ['KRW-BTC', 'KRW-XRP', 'KRW-CAP', 'KRW-PIEVERSE', 'KRW-AXL']; // last three: volatile, cover the rare candle/pattern signals
const CUTOFF = '2026-12-01T00:00Z', N = 2500;
const db = openDb();
const out = MARKETS.map((m) => {
  const bars = getBars1h(db, m).filter((b) => b.date < CUTOFF).slice(-N);
  const s = prepare1h(m, bars), x = ctxOf(s);
  const hits: [number, string][] = [];
  for (let i = 1; i < bars.length; i++) for (const sg of SIGNALS) if (sg.detect(x, i)) hits.push([i, sg.key]);
  const nn = (a: (number | null)[]) => a.map((v) => (v == null ? null : String(v)));
  return {
    market: m, keys: SIGNALS.map((g) => g.key),
    bars: bars.map((b) => [b.date, String(b.open), String(b.high), String(b.low), String(b.close), String(b.value)]),
    hits,
    // a few indicator series for direct numeric comparison
    ind: { avgValue24h: nn(s.avgValue20), rsi14: nn(x.rsi14), adx: nn(x.adx) },
  };
});
db.close();
writeFileSync('arena/app/src/test/resources/signals-bt.json.gz', gzipSync(JSON.stringify(out)));
for (const o of out) console.log(o.market, o.bars.length, 'bars', o.hits.length, 'hits', new Set(o.hits.map((h) => h[1])).size, 'distinct signals');
