import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, getBars } from '../lib/db.mts';
import { runPaper, PAPER_VARIANTS, type PaperRow } from '../lib/paper.mts';
import { prepare, simulate, btcBullByDate, VARIANT_PARAMS } from '../lib/strategy.mts';
import { breakoutSignalArray, simulateExit, TPSL_VARIANTS, isTpslVariant } from '../lib/exits.mts';

// 실시간 가상매매 = 과거 가상매매 확인: DB 복사본에서 최근 DAYS일을 하루씩 공개하며 runPaper를 돌리고,
// 결과 거래가 전체 데이터 simulate()와 같은지 비교한다. 매일 두 번 실행해 중복 기록이 없는지도 확인.
const DAYS = 60;
const dir = mkdtempSync(join(tmpdir(), 'bt-paper-'));
const path = join(dir, 'bt.db');
copyFileSync('data/bt.db', path);
const db = openDb(path);
db.exec('DELETE FROM paper_trades; DELETE FROM paper_meta; CREATE TABLE full AS SELECT * FROM candles;');
const dates = (db.prepare('SELECT DISTINCT date FROM candles ORDER BY date DESC LIMIT ?').all(DAYS) as { date: string }[]).map((r) => r.date).reverse();
const start = dates[0];
db.prepare('DELETE FROM candles WHERE date > ?').run(start);
db.close();

for (let k = 0; k < dates.length; k++) {
  if (k > 0) {
    const d = openDb(path);
    d.prepare('INSERT INTO candles SELECT * FROM full WHERE date = ?').run(dates[k]);
    d.close();
  }
  runPaper(path);
  const again = runPaper(path); // 같은 날 재실행 → 새 신호 없음
  assert.ok(again.skipped && again.newEntries === 0 && again.filledEntries === 0 && again.filledExits === 0, `rerun ${dates[k]}`);
}

const d = openDb(path);
const rows = d.prepare('SELECT * FROM paper_trades').all() as PaperRow[];
const warn = new Set((d.prepare('SELECT market FROM markets WHERE warning = 1').all() as { market: string }[]).map((r) => r.market));
const btc = getBars(d, 'KRW-BTC');
const bull = btcBullByDate(btc);
const btcOpen = new Map(btc.map((b) => [b.date, b.open] as const));
let compared = 0, skippedCarry = 0;
const perVariant: Record<string, number> = {};
for (const v of PAPER_VARIANTS) {
  const byMarket = new Map<string, PaperRow[]>();
  for (const r of rows.filter((r) => r.variant === v)) (byMarket.get(r.market) ?? byMarket.set(r.market, []).get(r.market)!).push(r);
  const markets = (d.prepare('SELECT market FROM markets WHERE delisted_at IS NULL').all() as { market: string }[]).map((r) => r.market);
  for (const m of markets) {
    if (warn.has(m)) continue; // 실시간만 투자유의 제외 → 비교 대상 아님
    const bars = getBars(d, m);
    if (!bars.length) continue;
    const ser = prepare(m, bars);
    const sim = isTpslVariant(v) ? simulateExit(ser, breakoutSignalArray(ser, TPSL_VARIANTS[v].signal), TPSL_VARIANTS[v].exit, btcOpen, 0) : simulate(ser, bull, btcOpen, 0, v, VARIANT_PARAMS[v]);
    // 시작일 이전부터 들고 있던 포지션이 있으면 두 방식의 출발점이 달라 비교 제외
    if (sim.some((t) => t.signalDate < start && (t.open || t.exitDate > start))) { skippedCarry++; continue; }
    const expect = sim.filter((t) => t.signalDate >= start);
    const got = (byMarket.get(m) ?? []).sort((a, b) => a.signal_date.localeCompare(b.signal_date));
    assert.equal(got.length, expect.length, `${v} ${m} count`);
    for (let i = 0; i < got.length; i++) {
      const g = got[i], e = expect[i];
      assert.equal(g.signal_date, e.signalDate, `${v} ${m} signal`);
      if (g.entry_date) assert.equal(g.entry_date, e.entryDate, `${v} ${m} entry date`);
      if (g.entry_price != null) assert.ok(Math.abs(g.entry_price - e.entryPrice) < 1e-9 * e.entryPrice, `${v} ${m} entry px`);
      if (!e.open) {
        assert.equal(g.exit_date, e.exitDate, `${v} ${m} exit date`);
        assert.ok(Math.abs(g.ret! - e.ret) < 1e-9, `${v} ${m} ret`);
      }
      compared++;
      perVariant[v] = (perVariant[v] ?? 0) + 1;
    }
  }
}
d.close();
rmSync(dir, { recursive: true, force: true });
console.log(`test-paper OK · ${DAYS}일 재생 · 가상매매 기록 ${rows.length}건 · 과거 가상매매와 일치 ${compared}건 ${JSON.stringify(perVariant)} · 시작 전 보유로 비교 제외 ${skippedCarry}종목`);
