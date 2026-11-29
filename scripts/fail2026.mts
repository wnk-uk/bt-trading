import { loadUniverse } from '../lib/sim.mts';
import { netReturn, buyFill, sellFill, slipFor, type Series } from '../lib/strategy.mts';
import { breakoutScan, simulateExit, BO_TIGHT, BO_TPSL } from '../lib/exits.mts';
import { sma } from '../lib/indicators.mts';

// 2026년 돌파 실패 원인 분석 (2026-11-29). 진단용 — 채택·선택 판정 아님, 여기서 나온 구간으로 규칙을 고르지 않는다.
// 실행 전에 확정한 설계:
//   대상 = 실시간 가상매매 중인 돌파 2개: bo-tight 신호(횡보≤10% 박스 돌파), bo-tpsl 신호(매집 K5·R20 후 돌파).
//   결과 = 10일 보유 순수익(t+1 시가 → t+10 종가, 비용 포함) · 가짜 돌파(진입 후 5봉 안에 종가 < 박스 고가)
//          · 20봉 최대 상승/하락(진입 체결가 기준) · 실제 익절/손절 규칙 결과.
//   특성 = 돌파 강도, 다음 날 시가 갭, 윗꼬리, 거래대금 배수, 박스 폭, 유동성, BTC 200일선·20일 수익률,
//          시장폭(50일선 위 종목 비율), 상장 후 경과일, 같은 날 동시 신호 수, 120일 고점 대비 위치.
//   비교 = 2023~2025 vs 2026: ① 특성 분포(구성 변화) ② 같은 특성 구간 안에서 결과(결과 변화).
const u = loadUniverse();
const t0 = Date.now();
const H = 10, FAKE = 5, MF = 20;

// 시장폭: 날짜별 50일선 위 종목 비율 (거래대금 ≥5억 종목만)
const breadth = new Map<string, [number, number]>();
for (const s of u.series) {
  const m50 = sma(s.bars.map((b) => b.close), 50);
  s.bars.forEach((b, i) => {
    if (m50[i] == null || (s.avgValue20[i] ?? 0) < 5e8) return;
    const v = breadth.get(b.date) ?? [0, 0];
    v[0] += b.close > m50[i]! ? 1 : 0; v[1]++;
    breadth.set(b.date, v);
  });
}
const btc = u.series.find((s) => s.market === 'KRW-BTC')!;
const btc200 = sma(btc.bars.map((b) => b.close), 200);
const btcIdx = new Map(btc.bars.map((b, i) => [b.date, i] as const));

type Row = {
  rule: string; market: string; date: string; year: string;
  ret10: number | null; fake: boolean | null; mfe: number | null; mae: number | null; ruleRet: number | null; ruleWin: boolean | null;
  strength: number; gap: number | null; wick: number; volx: number; boxW: number; adv: number;
  btcAbove200: boolean | null; btc20: number | null; breadth: number | null; age: number; crowd: number; fromHigh: number;
};

function rows(rule: string, sig: typeof BO_TIGHT): Row[] {
  const out: Row[] = [];
  for (const s of u.series) {
    if (s.market === 'KRW-BTC') continue;
    const scan = breakoutScan(s, sig.signal);
    const trades = new Map(simulateExit(s, scan.map((x) => x != null), sig.exit, u.btcOpen, u.btcLast).map((t) => [t.signalDate, t] as const));
    scan.forEach((box, i) => {
      if (!box) return;
      out.push(feature(rule, s, i, box, trades.get(s.bars[i].date)));
    });
  }
  // 같은 날 동시 신호 수
  const byDate = new Map<string, number>();
  for (const r of out) byDate.set(r.date, (byDate.get(r.date) ?? 0) + 1);
  for (const r of out) r.crowd = byDate.get(r.date)!;
  return out;
}

function feature(rule: string, s: Series, i: number, box: { top: number; low: number }, tr: ReturnType<typeof simulateExit>[number] | undefined): Row {
  const b = s.bars, x = b[i], ent = i + 1, slip = slipFor(s.avgValue20[i]);
  const buy = ent < b.length ? buyFill(b[ent].open, slip) : null;
  const ret10 = buy && ent + H - 1 < b.length ? netReturn(buy, sellFill(b[ent + H - 1].close, slip)) : null;
  let fake: boolean | null = null;
  if (ent + FAKE - 1 < b.length) fake = b.slice(ent, ent + FAKE).some((y) => y.close < box.top);
  let mfe: number | null = null, mae: number | null = null;
  if (buy && ent + MF - 1 < b.length) {
    const w = b.slice(ent, ent + MF);
    mfe = Math.max(...w.map((y) => y.high)) / buy - 1;
    mae = Math.min(...w.map((y) => y.low)) / buy - 1;
  }
  const bi = btcIdx.get(x.date);
  const br = breadth.get(x.date);
  const hi120 = Math.max(...b.slice(Math.max(0, i - 120), i + 1).map((y) => y.high));
  const done = tr && !tr.open;
  return {
    rule, market: s.market, date: x.date, year: x.date.slice(0, 4),
    ret10, fake, mfe, mae, ruleRet: done ? tr.ret : null, ruleWin: done ? tr.ret > 0 : null,
    strength: x.close / box.top - 1,
    gap: ent < b.length ? b[ent].open / x.close - 1 : null,
    wick: x.high > x.low ? (x.high - x.close) / (x.high - x.low) : 0,
    volx: x.value / (s.avgValue20[i] || x.value),
    boxW: box.top / box.low - 1,
    adv: s.avgValue20[i] ?? 0,
    btcAbove200: bi != null && btc200[bi] != null ? btc.bars[bi].close > btc200[bi]! : null,
    btc20: bi != null && bi >= 20 ? btc.bars[bi].close / btc.bars[bi - 20].close - 1 : null,
    breadth: br ? br[0] / br[1] : null,
    age: i,
    crowd: 0,
    fromHigh: x.close / hi120 - 1,
  };
}

// ── 출력 도우미
const pc = (v: number | null | undefined, d = 1) => (v == null || Number.isNaN(v) ? '—' : `${(v * 100).toFixed(d)}%`);
const mean = (a: number[]) => (a.length ? a.reduce((p, q) => p + q, 0) / a.length : NaN);
const med = (a: number[]) => { if (!a.length) return NaN; const z = [...a].sort((p, q) => p - q); return z[Math.floor(z.length / 2)]; };
const nn = <T,>(a: (T | null)[]) => a.filter((v): v is T => v != null);
function outcome(rs: Row[]) {
  const r10 = nn(rs.map((r) => r.ret10)), fk = nn(rs.map((r) => r.fake)), rw = nn(rs.map((r) => r.ruleWin)), rr = nn(rs.map((r) => r.ruleRet));
  return {
    건수: rs.length,
    '10일 승률': pc(r10.filter((v) => v > 0).length / r10.length),
    '10일 평균': pc(mean(r10), 2),
    가짜돌파: pc(fk.filter(Boolean).length / fk.length),
    'MFE20 중앙': pc(med(nn(rs.map((r) => r.mfe)))),
    'MAE20 중앙': pc(med(nn(rs.map((r) => r.mae)))),
    '규칙 승률': pc(rw.filter(Boolean).length / rw.length),
    '규칙 평균': pc(mean(rr), 2),
  };
}
const PERIODS: [string, (r: Row) => boolean][] = [
  ['~2022', (r) => r.year < '2023'], ['2023', (r) => r.year === '2023'], ['2024', (r) => r.year === '2024'], ['2025', (r) => r.year === '2025'], ['2026', (r) => r.year === '2026'],
];
const PRE = (r: Row) => r.year >= '2023' && r.year <= '2025';
const Y26 = (r: Row) => r.year === '2026';

type Feat = { name: string; get: (r: Row) => number | boolean | null; cuts?: number[]; fmt?: (v: number) => string };
const FEATS: Feat[] = [
  { name: '돌파 강도 (종가/박스 고가)', get: (r) => r.strength, cuts: [0.02, 0.05, 0.1] },
  { name: '다음 날 시가 갭', get: (r) => r.gap, cuts: [-0.01, 0, 0.01] },
  { name: '윗꼬리 비율', get: (r) => r.wick, cuts: [0.2, 0.4] },
  { name: '거래대금 배수 (20일 평균 대비)', get: (r) => r.volx, cuts: [2, 4, 8], fmt: (v) => `${v}배` },
  { name: '박스 폭', get: (r) => r.boxW, cuts: [0.1, 0.15, 0.2] },
  { name: '20일 평균 거래대금', get: (r) => r.adv, cuts: [1e9, 5e9, 2e10], fmt: (v) => `${v / 1e8}억` },
  { name: 'BTC 200일선 위', get: (r) => r.btcAbove200 },
  { name: 'BTC 20일 수익률', get: (r) => r.btc20, cuts: [-0.05, 0, 0.05] },
  { name: '시장폭 (50일선 위 비율)', get: (r) => r.breadth, cuts: [0.3, 0.5, 0.7] },
  { name: '상장 후 경과 (봉)', get: (r) => r.age, cuts: [120, 365, 1000], fmt: (v) => `${v}봉` },
  { name: '같은 날 동시 신호 수', get: (r) => r.crowd, cuts: [2, 4, 8], fmt: (v) => `${v}건` },
  { name: '120일 고점 대비', get: (r) => r.fromHigh, cuts: [-0.5, -0.3, -0.1] },
];
function bucket(f: Feat, r: Row): string | null {
  const v = f.get(r);
  if (v == null) return null;
  if (typeof v === 'boolean') return v ? '예' : '아니오';
  const cuts = f.cuts!, fm = f.fmt ?? ((c: number) => pc(c, 0));
  const k = cuts.findIndex((c) => v < c);
  return k === -1 ? `≥${fm(cuts.at(-1)!)}` : k === 0 ? `<${fm(cuts[0])}` : `${fm(cuts[k - 1])}~${fm(cuts[k])}`;
}
const win10 = (rs: Row[]) => { const a = nn(rs.map((r) => r.ret10)); return a.length ? a.filter((v) => v > 0).length / a.length : null; };

for (const [rule, sig] of [['bo-tight 신호 (횡보≤10% 박스 돌파)', BO_TIGHT], ['bo-tpsl 신호 (매집 K5·R20 후 돌파)', BO_TPSL]] as const) {
  const all = rows(rule, sig);
  console.log(`\n════════ ${rule} · 신호 ${all.length}건`);
  console.log('\n[1] 기간별 결과');
  console.table(Object.fromEntries(PERIODS.map(([k, f]) => [k, outcome(all.filter(f))])));

  const pre = all.filter(PRE), y26 = all.filter(Y26);
  console.log('\n[2] 특성 구간별: 2023~25 vs 2026 — 비중(구성) · 10일 승률(결과)');
  for (const f of FEATS) {
    const keys = [...new Set(all.map((r) => bucket(f, r)).filter((k): k is string => k != null))];
    const order = f.cuts ? [`<${(f.fmt ?? ((c: number) => pc(c, 0)))(f.cuts[0])}`] : [];
    keys.sort((a, b) => (order.includes(a) ? -1 : order.includes(b) ? 1 : 0) || (a.startsWith('≥') ? 1 : b.startsWith('≥') ? -1 : 0));
    const tbl: Record<string, object> = {};
    for (const k of keys) {
      const p = pre.filter((r) => bucket(f, r) === k), q = y26.filter((r) => bucket(f, r) === k);
      tbl[k] = { '비중 23~25': pc(p.length / pre.length, 0), '비중 26': pc(q.length / (y26.length || 1), 0), '승률 23~25': pc(win10(p)), '승률 26': pc(win10(q)), 'n 23~25': p.length, 'n 26': q.length };
    }
    console.log(`\n· ${f.name}`);
    console.table(tbl);
  }

  // [3] 구성 효과 vs 결과 효과: 2023~25의 구간별 승률을 2026의 구성 비중으로 다시 가중 → "구성만 바뀌었다면 기대되는 승률"
  console.log('\n[3] 구성 효과 분해 (10일 승률): 2026 구성으로 2023~25 승률을 재가중');
  const base = win10(pre)!, act = win10(y26)!;
  const dec: Record<string, object> = {};
  for (const f of FEATS) {
    let num = 0, den = 0;
    for (const k of new Set(y26.map((r) => bucket(f, r)).filter((k): k is string => k != null))) {
      const w = y26.filter((r) => bucket(f, r) === k && r.ret10 != null).length;
      const p = win10(pre.filter((r) => bucket(f, r) === k));
      if (p == null) continue;
      num += w * p; den += w;
    }
    const exp = den ? num / den : null;
    dec[f.name] = { '23~25 실제': pc(base), '구성만 26처럼': pc(exp), '26 실제': pc(act), '구성으로 설명': exp == null ? '—' : pc((base - exp) / (base - act), 0) };
  }
  console.table(dec);

  // [4] 2026년 월별 — 특정 구간에 몰렸나
  console.log('\n[4] 2026년 월별');
  const months = [...new Set(y26.map((r) => r.date.slice(0, 7)))].sort();
  console.table(Object.fromEntries(months.map((m) => {
    const rs = y26.filter((r) => r.date.startsWith(m));
    const b = rs.map((r) => r.breadth).filter((v): v is number => v != null);
    return [m, { ...outcome(rs), 'BTC 20일': pc(mean(nn(rs.map((r) => r.btc20)))), 시장폭: pc(mean(b), 0) }];
  })));
}
console.log(`\n(${((Date.now() - t0) / 1000).toFixed(1)}초)`);
