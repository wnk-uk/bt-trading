import { openDb, getBars } from '../lib/db.mts';

// 데이터 점검 (VALIDATION.md §1): 날짜 공백 · 0 거래량 · 하루 ±50% 초과 변동.
const DAY = 86_400_000;
const db = openDb();
const markets = (db.prepare('SELECT DISTINCT market FROM candles ORDER BY market').all() as { market: string }[]).map((r) => r.market);

const rows: { market: string; bars: number; first: string; last: string; gaps: number; zeroVol: number; bigMoves: number }[] = [];
const bigList: string[] = [];
for (const market of markets) {
  const bars = getBars(db, market);
  let gaps = 0, zeroVol = 0, bigMoves = 0;
  for (let i = 0; i < bars.length; i++) {
    if (bars[i].volume === 0) zeroVol++;
    if (i === 0) continue;
    const dt = (Date.parse(bars[i].date) - Date.parse(bars[i - 1].date)) / DAY;
    if (dt > 1) gaps += dt - 1;
    const r = bars[i].close / bars[i - 1].close - 1;
    if (Math.abs(r) > 0.5) { bigMoves++; bigList.push(`${market} ${bars[i].date} ${(r * 100).toFixed(0)}%`); }
  }
  rows.push({ market, bars: bars.length, first: bars[0].date, last: bars[bars.length - 1].date, gaps, zeroVol, bigMoves });
}

const flagged = rows.filter((r) => r.gaps || r.zeroVol || r.bigMoves);
console.log(`종목 ${rows.length} · 이상 표시 ${flagged.length}`);
console.table(flagged);
console.log(`±50% 초과 일변동 ${bigList.length}건:`);
for (const s of bigList) console.log('  ' + s);
const lastDates = new Map<string, number>();
for (const r of rows) lastDates.set(r.last, (lastDates.get(r.last) ?? 0) + 1);
console.log('마지막 봉 날짜 분포:', Object.fromEntries(lastDates));
db.close();
