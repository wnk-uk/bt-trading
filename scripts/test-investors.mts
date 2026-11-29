import assert from 'node:assert/strict';
import { openDb, getBars } from '../lib/db.mts';
import { prepare } from '../lib/strategy.mts';
import { simulateExit } from '../lib/exits.mts';
import { simulateInvestor, runAccount, TPSL_MAX_HOURS, type InvestorExit, type AcctEvent } from '../lib/investors.mts';

// 가상 투자자 매매 테스트
// 1) 목표 이익·손절선 매도 = 기존 기법의 계산(simulateExit)과 같은 거래
// 2) 실시간 = 과거: t일까지 자른 데이터로 매매해도 그 전에 끝난 거래는 전체 데이터와 같음 (매도 판정이 미래 봉을 안 봄)
// 3) 100만 원 계좌: 자금·종목 수 제한을 사실상 없애면 종목별 매매와 같은 거래·수익률
const db = openDb();
const markets = ['KRW-BTC', 'KRW-ETH', 'KRW-XRP', 'KRW-DOGE', 'KRW-SOL', 'KRW-ARDR'];
const exits: InvestorExit[] = [{ kind: 'hold', hours: 240 }, { kind: 'hold', hours: 120 }, { kind: 'tpsl', tp: 0.1, sl: 0.05 }, { kind: 'tpsl', tp: 0.3, sl: 0.2 }, { kind: 'ma20' }];
const btcOpen = new Map<string, number>();
let trades = 0, cuts = 0;
for (const m of markets) {
  const s = prepare(m, getBars(db, m));
  const sig = s.bars.map((_, i) => (i * 7919) % 23 === 0); // 고정된 가짜 신호
  // 1)
  for (const [tp, sl] of [[0.1, 0.05], [0.2, 0.1]]) {
    const a = simulateInvestor(s, sig, { kind: 'tpsl', tp, sl }, btcOpen, 1);
    const b = simulateExit(s, sig, { kind: 'tpsl', tp, sl, maxDays: TPSL_MAX_HOURS / 24 }, btcOpen, 1);
    assert.deepEqual(a, b, `${m} tp${tp} sl${sl}: 기존 계산과 다름`);
  }
  // 2)
  for (const exit of exits) {
    const full = simulateInvestor(s, sig, exit, btcOpen, 1);
    trades += full.length;
    for (let k = 1; k <= 20; k++) {
      const cut = Math.floor((s.bars.length * k) / 21);
      const part = simulateInvestor(prepare(m, s.bars.slice(0, cut)), sig.slice(0, cut), exit, btcOpen, 1).filter((t) => !t.open);
      const want = full.filter((t) => t.exitDate <= s.bars[cut - 1].date && !t.open);
      assert.deepEqual(part, want, `${m} ${JSON.stringify(exit)} ${s.bars[cut - 1].date}까지 자른 데이터: 거래가 다름`);
      cuts++;
    }
  }
}
// 3)
const series = markets.map((m) => prepare(m, getBars(db, m)));
const days = [...new Set(series.flatMap((s) => s.bars.map((b) => b.date)))].sort();
const dayIdx = new Map(days.map((d, k) => [d, k]));
const idx = series.map((s) => new Map(s.bars.map((b, i) => [b.date, i])));
let acct = 0;
for (const exit of exits) {
  const sigs = series.map((s) => s.bars.map((_, i) => (i * 7919) % 23 === 0));
  const ev: AcctEvent[] = series.flatMap((s, c) => sigs[c].flatMap((on, i) => (on ? [{ day: dayIdx.get(s.bars[i].date)!, c, i, rank: 0, tech: 't', exit }] : []))).sort((a, b) => a.day - b.day);
  const a = runAccount(series, idx, days, days[0], ev, 1e15, 1000);
  const want = series.flatMap((s, c) => simulateInvestor(s, sigs[c], exit, btcOpen, 1));
  const key = (t: { market: string; entryDate: string }) => `${t.market}|${t.entryDate}`;
  const got = new Map(a.trades.map((t) => [key(t), t]));
  assert.equal(a.trades.length, want.length, `${JSON.stringify(exit)}: 계좌 거래 수 ${a.trades.length} ≠ 종목별 ${want.length}`);
  for (const w of want) {
    const g = got.get(key(w));
    assert.ok(g, `${JSON.stringify(exit)} ${key(w)}: 계좌에 없음`);
    assert.equal(g.exitDate ?? null, w.open ? null : w.exitDate, `${key(w)} 판 날`);
    assert.ok(Math.abs(g.ret - w.ret) < 1e-9, `${key(w)} 수익률 ${g.ret} ≠ ${w.ret}`);
  }
  acct += a.trades.length;
}
console.log(`OK: 계좌 거래 ${acct.toLocaleString()}건 = 종목별 매매`);
db.close();
assert.ok(trades > 0);
console.log(`OK: 거래 ${trades.toLocaleString()}건 · 자른 지점 ${cuts}곳 — 기존 계산과 같고 미래 데이터 누출 없음`);
