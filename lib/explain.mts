import { sma } from './indicators.mts';
import { LIQUIDITY_MIN_KRW, REGIME_MA_DAYS } from './queries.mts';
import { VARIANT_PARAMS, type Series } from './strategy.mts';
import { accumMetrics, ACCUM_FIXED, BREAKOUT_WAIT } from './accum.mts';
import { breakoutScan, tpslCheck, tpslPrices } from './exits.mts';
import { krw, eok, signedPct } from './format.mts';
import type { How } from './techniques.mts';

// 거래 1건의 "왜 샀고 왜 팔았나"를 실제 수치로 설명한다.
// 모든 수치는 시뮬레이션·실시간 가상매매가 쓰는 같은 함수(accumMetrics, breakoutScan, tpslCheck, 이동평균)에서 다시 계산한다.

export type Check = { label: string; value: string; rule: string; pass: boolean | null }; // pass null = 참고 정보
export type Tone = 'setup' | 'signal' | 'entry' | 'exit' | 'tp' | 'sl' | 'box' | 'stop';
export type FlowTag = 'tp' | 'sl' | 'time' | 'trend' | 'trail' | 'open' | 'pending' | 'wait';
export type Explain = {
  summary: string; // 진입 이유 한 줄
  // 목록용 한 줄 흐름: 어떤 선(가격)에 의해 진입 → 어떤 선에서 청산
  flow: { entry: string; exit: string; tag: FlowTag };
  setup: { date: string; checks: Check[] } | null;
  entry: { date: string; checks: Check[] };
  exit: { title: string; date: string | null; checks: Check[] };
  levels: { price: number; label: string; tone: Tone }[];
  marks: { date: string; label: string; tone: Tone }[];
  window: { from: number; to: number }; // 차트 구간 (bars 인덱스, 끝 포함)
};
export type TradeRef = { signalDate: string; entryDate: string | null; exitDate: string | null; closed: boolean };

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

let btcCache: { last: string; close: Map<string, number>; ma: Map<string, number | null> } | null = null;
function btcRegime(btc: Series) {
  const last = btc.bars[btc.bars.length - 1].date;
  if (btcCache?.last !== last) {
    const ma = sma(btc.bars.map((b) => b.close), REGIME_MA_DAYS);
    btcCache = { last, close: new Map(btc.bars.map((b) => [b.date, b.close])), ma: new Map(btc.bars.map((b, i) => [b.date, ma[i]])) };
  }
  return btcCache;
}

// 목록 화면에서 같은 종목의 거래 여러 건을 설명할 때 돌파 스캔을 반복하지 않도록 (데이터가 바뀌면 키가 달라짐)
const scanCache = new Map<string, ReturnType<typeof breakoutScan>>();
function scanOf(s: Series, p: { volMult: number; flatRange: number }) {
  const key = `${s.market}|${s.bars.length}|${s.bars.at(-1)?.date}|${p.volMult}|${p.flatRange}`;
  let v = scanCache.get(key);
  if (!v) {
    if (scanCache.size > 2000) scanCache.clear();
    scanCache.set(key, (v = breakoutScan(s, p)));
  }
  return v;
}

function accumChecks(s: Series, i: number, p: { volMult: number; flatRange: number }): Check[] {
  const m = accumMetrics(s, i);
  if (!m) return [{ label: '이력', value: `${i + 1}일`, rule: `${ACCUM_FIXED.baseWindow + ACCUM_FIXED.flatWindow}일 이상 필요`, pass: false }];
  return [
    { label: '거래량 급증', value: `${(m.volume / m.base).toFixed(1)}배 (직전 60일 중앙값 대비)`, rule: `≥ ${p.volMult}배`, pass: m.volume >= p.volMult * m.base },
    { label: '가격 횡보', value: `20일 종가 폭 ${pct(m.range)}`, rule: `≤ ${pct(p.flatRange)}`, pass: m.range <= p.flatRange },
    { label: '당일 등락', value: signedPct(m.dayMove, 1), rule: `±${pct(ACCUM_FIXED.maxDayMove)} 이내 (급등락 날 제외)`, pass: Math.abs(m.dayMove) <= ACCUM_FIXED.maxDayMove },
    { label: '유동성', value: m.avgValue == null ? '—' : `직전 20일 평균 거래대금 ${eok(m.avgValue)}`, rule: `≥ ${eok(ACCUM_FIXED.minAvgValue)}`, pass: m.avgValue != null && m.avgValue >= ACCUM_FIXED.minAvgValue },
    { label: '매집량≈', value: `${m.excess.toFixed(1)}일치`, rule: '참고: 20일간 평소보다 더 거래된 양 (평소 하루치 단위)', pass: null },
  ];
}

export function explainTrade(how: How, s: Series, btc: Series, t: TradeRef): Explain {
  const { bars } = s;
  const idx = (d: string) => bars.findIndex((b) => b.date === d);
  const sig = idx(t.signalDate);
  const ent = t.entryDate ? idx(t.entryDate) : -1;
  const xi = t.closed && t.exitDate ? idx(t.exitDate) : -1;
  const last = bars.length - 1;
  const b = bars[sig];
  const levels: Explain['levels'] = [];
  const marks: Explain['marks'] = [];
  let setup: Explain['setup'] = null;
  let summary = '';
  let entryLine = '';
  let exitLine = '';
  let tag: FlowTag = 'open';
  let entryChecks: Check[] = [];
  let from = sig;

  // ── 진입 이유 (신호일 종가 기준)
  const e = how.entry;
  if (e.kind === 'trend') {
    const c = b.close, a = s.sma20[sig]!, m50 = s.sma50[sig]!, v = s.avgValue20[sig]!;
    const minExt = VARIANT_PARAMS[e.variant].minExt;
    const r = btcRegime(btc);
    const bc = r.close.get(b.date), bm = r.ma.get(b.date);
    entryChecks = [
      { label: '20일선 위', value: `종가 ${krw(c)} · 20일선 ${krw(a)} (${signedPct(c / a - 1, 1)})`, rule: '종가 > 20일선', pass: c > a },
      { label: '정배열 (20일선 > 50일선)', value: `20일선 ${krw(a)} · 50일선 ${krw(m50)}`, rule: '20일선 > 50일선', pass: a > m50 },
      ...(minExt > 0 ? [{ label: '20일선과 거리', value: `20일선보다 ${signedPct(c / a - 1, 1)}`, rule: `20일선보다 +${pct(minExt)} 이상 위`, pass: c >= a * (1 + minExt) }] : []),
      { label: '유동성', value: `20일 평균 거래대금 ${eok(v)}`, rule: `≥ ${eok(LIQUIDITY_MIN_KRW)}`, pass: v >= LIQUIDITY_MIN_KRW },
      e.variant === 'noregime'
        ? { label: `BTC ${REGIME_MA_DAYS}일선`, value: bc && bm ? `BTC ${krw(bc)} · ${REGIME_MA_DAYS}일선 ${krw(bm)}` : '—', rule: '참고 (이 방식은 BTC를 안 봄)', pass: null }
        : { label: `BTC ${REGIME_MA_DAYS}일선`, value: bc && bm ? `BTC ${krw(bc)} · ${REGIME_MA_DAYS}일선 ${krw(bm)} (${signedPct(bc / bm - 1, 1)})` : `${REGIME_MA_DAYS}일선 이력 부족 → 조건 안 봄`, rule: `BTC 종가가 ${REGIME_MA_DAYS}일선 위 (시장 하락기 아님)`, pass: bm == null || (bc ?? 0) >= bm },
    ];
    summary = `정배열 상승 추세 · 20일선 대비 ${signedPct(c / a - 1, 1)} · 거래대금 ${eok(v)}`;
    entryLine = minExt > 0
      ? `종가 ${krw(c)}가 20일선 ${krw(a)}보다 ${signedPct(c / a - 1, 1)} 위에서 마감(기준 +${pct(minExt)} 이상) → 진입`
      : `20일선 ${krw(a)} 위 정배열 마감(종가 ${krw(c)}) → 진입`;
    from = sig - 50;
  } else if (e.kind === 'accum') {
    entryChecks = accumChecks(s, sig, e.p);
    const m = accumMetrics(s, sig);
    summary = m ? `횡보(20일 폭 ${pct(m.range)}) 중 거래량 ${(m.volume / m.base).toFixed(1)}배 → 매집 추정` : '';
    entryLine = m ? `횡보 중 거래량 ${(m.volume / m.base).toFixed(1)}배(≥ ${e.p.volMult}배) 급증 → 진입` : '';
    from = sig - 60;
  } else {
    const st = scanOf(s, e.p)[sig];
    if (!st) {
      entryChecks = [{ label: '돌파 신호', value: '재현 안 됨', rule: '같은 규칙으로 다시 계산했을 때 신호가 나와야 함', pass: false }];
    } else {
      setup = { date: bars[st.idx].date, checks: accumChecks(s, st.idx, e.p) };
      marks.push({ date: bars[st.idx].date, label: '매집 셋업', tone: 'setup' });
      levels.push({ price: st.top, label: '박스 고가', tone: 'box' }, { price: st.low, label: '박스 저가', tone: 'box' });
      entryChecks = [
        { label: '박스 돌파', value: `종가 ${krw(b.close)} · 박스 고가 ${krw(st.top)} (${signedPct(b.close / st.top - 1, 1)})`, rule: '종가 > 셋업일까지 20일 최고가', pass: b.close > st.top },
        { label: '셋업 후 경과', value: `${sig - st.idx}일`, rule: `≤ ${BREAKOUT_WAIT}일`, pass: sig - st.idx <= BREAKOUT_WAIT },
        { label: '박스 하단 유지', value: `박스 저가 ${krw(st.low)}`, rule: '셋업 뒤 종가가 박스 저가 아래로 안 내려감', pass: true },
      ];
      const m = accumMetrics(s, st.idx)!;
      entryLine = `박스 고가 ${krw(st.top)} 돌파 마감(종가 ${krw(b.close)}) → 진입`;
      summary = `${bars[st.idx].date} 횡보 중 거래량 ${(m.volume / m.base).toFixed(1)}배(매집 추정) → ${sig - st.idx}일 뒤 박스 고가 ${signedPct(b.close / st.top - 1, 1)} 돌파`;
      from = st.idx - 25;
    }
  }
  marks.push({ date: b.date, label: '신호', tone: 'signal' });
  if (ent >= 0) marks.push({ date: bars[ent].date, label: '진입', tone: 'entry' });

  // ── 청산 이유
  let exit: Explain['exit'];
  const x = how.exit;
  const end = xi >= 0 ? xi : last;
  if (ent < 0) {
    exit = { title: '진입 대기 — 신호 다음 날 시가에 매수', date: null, checks: [] };
    exitLine = `내일 시가 매수 후 ${x.kind === 'sma20' ? '종가가 20일선 아래 마감하면 청산' : x.kind === 'trail' ? `최고 종가 −${pct(x.trail)} 이탈하면 청산` : `시가 +${pct(x.tp)} 익절선 / −${pct(x.sl)} 손절선`}`;
    tag = 'wait';
  } else if (x.kind === 'sma20') {
    const k = xi >= 0 ? xi - 1 : last;
    const c = bars[k].close, a = s.sma20[k]!;
    const hit = c < a;
    exit = {
      title: xi >= 0 ? '종가가 20일선 아래로 마감 → 다음 날 시가 청산' : hit ? '청산 신호 → 다음 날 시가 청산 대기' : '보유 중 — 종가가 20일선 아래로 마감하면 청산',
      date: xi >= 0 || hit ? bars[k].date : null,
      checks: [{ label: xi >= 0 ? '청산 신호일 종가' : `현재 종가 (${bars[k].date})`, value: `${krw(c)} · 20일선 ${krw(a)} (${signedPct(c / a - 1, 1)})`, rule: '종가 < 20일선이면 청산', pass: hit }],
    };
    if (xi < 0) levels.push({ price: a, label: '청산선(20일선)', tone: 'stop' });
    exitLine = xi >= 0 ? `20일선 ${krw(a)} 아래 마감(종가 ${krw(c)}) → 청산` : hit ? `20일선 ${krw(a)} 아래 마감 → 다음 날 시가 청산 예정` : `청산선 20일선 ${krw(a)} (현재 ${signedPct(c / a - 1, 1)})`;
    tag = xi >= 0 ? 'trend' : hit ? 'pending' : 'open';
  } else if (x.kind === 'trail') {
    const k = xi >= 0 ? xi - 1 : last;
    let peak = bars[ent].open, peakDate = bars[ent].date;
    for (let j = ent; j <= k; j++) if (bars[j].close > peak) { peak = bars[j].close; peakDate = bars[j].date; }
    const c = bars[k].close, stop = peak * (1 - x.trail), hit = c <= stop;
    exit = {
      title: xi >= 0 ? `최고 종가 대비 −${pct(x.trail)} 하락 → 다음 날 시가 청산` : hit ? '청산 신호 → 다음 날 시가 청산 대기' : `보유 중 — 최고 종가 대비 −${pct(x.trail)} 이하로 마감하면 청산`,
      date: xi >= 0 || hit ? bars[k].date : null,
      checks: [
        { label: '보유 중 최고 종가', value: `${krw(peak)} (${peakDate})`, rule: '진입 시가 포함', pass: null },
        { label: xi >= 0 ? '청산 신호일 종가' : `현재 종가 (${bars[k].date})`, value: `${krw(c)} (최고 대비 ${signedPct(c / peak - 1, 1)})`, rule: `≤ ${krw(stop)} (최고 −${pct(x.trail)})`, pass: hit },
      ],
    };
    levels.push({ price: stop, label: `청산선 (최고 −${pct(x.trail)})`, tone: 'stop' });
    exitLine = xi >= 0 ? `최고 종가 ${krw(peak)} −${pct(x.trail)} 청산선 ${krw(stop)} 이탈 → 청산` : hit ? `청산선 ${krw(stop)} 이탈 → 다음 날 시가 청산 예정` : `청산선 ${krw(stop)} (최고 종가 ${krw(peak)} −${pct(x.trail)})`;
    tag = xi >= 0 ? 'trail' : hit ? 'pending' : 'open';
  } else {
    const o = bars[ent].open;
    const { tpPx, slPx } = tpslPrices(o, x);
    levels.push({ price: tpPx, label: `익절 +${pct(x.tp)}`, tone: 'tp' }, { price: slPx, label: `손절 −${pct(x.sl)}`, tone: 'sl' });
    const basis = { label: '기준', value: `진입 봉 시가 ${krw(o)}`, rule: `익절 ${krw(tpPx)} / 손절 ${krw(slPx)}`, pass: null };
    // tpslCheck의 slip=0: 여기선 익절/손절/기간 판정만 쓰고 체결가는 안 씀
    // 기간 정리는 다음 날 시가에 체결되므로, 그날 고가·저가를 익절·손절로 읽으면 안 된다
    const timeExit = xi > ent && tpslCheck(bars, ent, xi - 1, x, 0) === 'time';
    const hit = xi >= 0 && !timeExit ? tpslCheck(bars, ent, xi, x, 0) : null;
    if (hit && hit !== 'time') {
      const bb = bars[xi], gap = xi > ent;
      const raw = hit.kind === 'sl' ? (gap ? Math.min(bb.open, slPx) : slPx) : gap ? Math.max(bb.open, tpPx) : tpPx;
      // 시가가 이미 손절가 아래·익절가 위(갭)면 순서가 분명하므로 "둘 다 닿음 → 손절 간주"가 아니다
      const both = bb.low <= slPx && bb.high >= tpPx && !(gap && (bb.open <= slPx || bb.open >= tpPx));
      const note = both ? ' (같은 날 익절선도 닿음 → 손절 간주)' : gap && raw === bb.open ? ` (갭으로 시가 ${krw(raw)} 체결)` : '';
      exitLine = hit.kind === 'tp' ? `익절선 ${krw(tpPx)} (+${pct(x.tp)}) 도달 → 익절${note}` : `손절선 ${krw(slPx)} (−${pct(x.sl)}) 도달 → 손절${note}`;
      tag = hit.kind;
      exit = {
        title: hit.kind === 'tp' ? `장중 익절가 도달 (+${pct(x.tp)})` : `장중 손절가 도달 (−${pct(x.sl)})`,
        date: bb.date,
        checks: [
          basis,
          { label: `${bb.date} 고가 / 저가`, value: `${krw(bb.high)} / ${krw(bb.low)}`, rule: hit.kind === 'tp' ? `고가 ≥ ${krw(tpPx)}` : `저가 ≤ ${krw(slPx)}`, pass: true },
          ...(both ? [{ label: '같은 날 둘 다 닿음', value: '익절·손절 모두', rule: '일봉으로는 순서를 몰라 손절로 간주 (보수적)', pass: null }] : []),
          { label: '체결 기준가', value: krw(raw), rule: gap && raw === bb.open ? '시가가 이미 넘어가 있어(갭) 시가 체결' : '기준가 그대로 체결', pass: null },
        ],
      };
    } else if (xi >= 0) {
      exitLine = `${x.maxDays}일간 익절선 ${krw(tpPx)}·손절선 ${krw(slPx)} 미도달 → 기간 정리`;
      tag = 'time';
      exit = { title: `${x.maxDays}일 경과 → 다음 날 시가 정리`, date: bars[xi - 1].date, checks: [basis, { label: '보유', value: `${days(bars[ent].date, bars[xi - 1].date)}일 동안 익절·손절 모두 안 닿음`, rule: `${x.maxDays}일 지나면 정리`, pass: true }] };
    } else {
      const c = bars[last].close;
      const held = days(bars[ent].date, bars[last].date);
      const due = tpslCheck(bars, ent, last, x, 0) === 'time';
      exitLine = due ? `${x.maxDays}일 경과 → 다음 날 시가 정리 예정` : `익절선 ${krw(tpPx)} (+${pct(x.tp)}) / 손절선 ${krw(slPx)} (−${pct(x.sl)}) 감시 중`;
      tag = due ? 'pending' : 'open';
      exit = {
        title: tpslCheck(bars, ent, last, x, 0) === 'time' ? `${x.maxDays}일 경과 → 다음 날 시가 정리 대기` : '보유 중 — 익절가 또는 손절가에 닿으면 청산',
        date: null,
        checks: [
          basis,
          { label: `현재 종가 (${bars[last].date})`, value: `${krw(c)} (진입 시가 대비 ${signedPct(c / o - 1, 1)})`, rule: `익절까지 ${signedPct(tpPx / c - 1, 1)} · 손절까지 ${signedPct(slPx / c - 1, 1)}`, pass: null },
          { label: '보유 일수', value: `${held}일`, rule: `${x.maxDays}일 지나면 정리`, pass: null },
        ],
      };
    }
  }
  if (xi >= 0) marks.push({ date: bars[xi].date, label: '청산', tone: 'exit' });

  return {
    summary,
    flow: { entry: entryLine, exit: exitLine, tag },
    setup,
    entry: { date: b.date, checks: entryChecks },
    exit,
    levels,
    marks,
    window: { from: Math.max(0, from), to: Math.min(last, end + 15) },
  };
}
