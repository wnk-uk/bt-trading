import type { DatabaseSync } from 'node:sqlite';
import { openDb } from './db.mts';
import { buyFill, sellFill, netReturn, slipFor, exitSignal, COST, type Series, type Trade } from './strategy.mts';
import { tpslCheck } from './exits.mts';
import { ctxOf, SIGNALS, SIGNAL_MIN_ADV, type Ctx } from './signals.mts';
import { loadUniverse1h } from './universe1h.mts';
import { loadLiveAccounts, emptyAccount, kstStartKey } from './live.mts';

// 가상 투자자 리그 (2026-11-29~30 사용자 확정).
//   **1시간봉 기준** (2026-11-30 사용자: 하루 한 번 매수로는 데이터가 안 쌓임). 신호·지표는 일봉과 같은 코드를 봉 단위로 (20일선 → 20시간선).
//   매매 기법 = 매수 신호(차트 신호 34개) + 매도 규칙(31가지) + BTC 조건(2가지) → 목록(CATALOG) 2,108개. 과거 성적(1시간봉 1년)을 매일 계산해 DB에 보관.
//   투자자 = 정해진 기법이 없다. 각자의 "판단 방식"(어떤 성적을, 어느 기간으로, 어떤 조건에서 보는지)으로
//            그 시점까지 알려진 성적만 보고 좋아 보이는 기법을 골라 투자하고, 주기마다 다시 고른다 (2026-11-30 원칙).
//   계좌: 1인당 100만 원, 동시 최대 SLOTS종목, 한 종목에 (전날 평가액 ÷ SLOTS)까지, 같은 날 신호가 많으면 고른 순위 → 거래대금 순.
//   매매 시작일(설정 화면) 이후 새로 나온 시세로만 매매. 그 전 데이터의 성적은 판단 자료이자 참고.
//   28일마다 실시간 청산 10건 이상인 투자자 중 계좌 수익률 하위 절반을 탈락시키고, 상위 절반의 판단 방식을 섞고 바꿔 같은 수를 만든다.
//   최종 후보 = 실시간 28일·청산 30건 이상 + 계좌 수익 > 0 + 거래당 평균 > 0 + 상위 1% 제외 평균 > 0.

// ── 매매 기법 ─────────────────────────────────────────

export type InvestorExit = { kind: 'hold'; hours: number } | { kind: 'tpsl'; tp: number; sl: number } | { kind: 'ma20' };
export type Tech = { signal: string; exit: InvestorExit; btc: 'bull' | 'any' };

export const CAPITAL = 1_000_000; // 투자자 1인당 시작 금액 (원)
export const SLOTS = 5; // 동시 보유 최대 종목 수
export const MIN_ORDER = 5_000; // 업비트 최소 주문 금액
export const GEN_DAYS = 28; // 세대 교체 주기
export const SELECT_MIN_TRADES = 10; // 선발 대상이 되는 실시간 청산 건수
export const PASS_DAYS = 28;
export const PASS_TRADES = 30;
export const POPULATION = 204;
export const TPSL_MAX_HOURS = 72; // 익절·손절 기법도 이 시간이 지나면 정리
const TP = [0.02, 0.03, 0.05, 0.08, 0.12], SL = [0.01, 0.02, 0.03, 0.05, 0.08], HOLD = [3, 6, 12, 24, 48]; // 보유 시간
const ALL_EXITS: InvestorExit[] = [
  ...HOLD.map((hours) => ({ kind: 'hold' as const, hours })),
  ...TP.flatMap((tp) => SL.map((sl) => ({ kind: 'tpsl' as const, tp, sl }))),
  { kind: 'ma20' },
];
export const CATALOG: Tech[] = SIGNALS.flatMap((sg) => ALL_EXITS.flatMap((exit) => (['bull', 'any'] as const).map((btc) => ({ signal: sg.key, exit, btc }))));

const pctTxt = (x: number) => `${Math.round(x * 100)}%`;
export function techKey(t: Tech) {
  const e = t.exit.kind === 'hold' ? `hold${t.exit.hours}h` : t.exit.kind === 'tpsl' ? `tp${t.exit.tp}sl${t.exit.sl}` : 'ma20';
  return `${t.signal}|${e}|${t.btc}`;
}
const signalName = (key: string) => SIGNALS.find((s) => s.key === key)?.name ?? key;
export const signalGroup = (key: string) => SIGNALS.find((s) => s.key === key)?.group ?? '';
export function describeTech(t: Tech) {
  return {
    buy: signalName(t.signal),
    sell: t.exit.kind === 'hold' ? `산 뒤 ${t.exit.hours}시간 지나면 팖`
      : t.exit.kind === 'tpsl' ? `+${pctTxt(t.exit.tp)} 오르면 이익 실현, −${pctTxt(t.exit.sl)} 내리면 손절 (최대 ${TPSL_MAX_HOURS}시간)`
      : '1시간봉 종가가 20시간 평균선 아래로 내려가면 팖',
    btc: t.btc === 'bull' ? 'BTC가 280일 평균선 위일 때만 삼' : 'BTC 흐름과 상관없이 삼',
  };
}
export function shortTech(t: Tech) {
  const sell = t.exit.kind === 'hold' ? `${t.exit.hours}시간 보유` : t.exit.kind === 'tpsl' ? `+${pctTxt(t.exit.tp)} / −${pctTxt(t.exit.sl)}` : '20시간선 이탈 매도';
  return `${signalName(t.signal)} · ${sell} · ${t.btc === 'bull' ? 'BTC 280일선 위만' : 'BTC 무관'}`;
}
export const exitKindLabel: Record<InvestorExit['kind'], string> = { hold: '정해진 시간 보유', tpsl: '목표 이익·손절선', ma20: '20시간선 이탈 시 매도' };

// ── 투자자의 판단 방식 ─────────────────────────────────────

export type Judgment = {
  // ── 기법을 고르는 기준 (성적표를 어떻게 읽나)
  metric: 'win' | 'mean' | 'safe'; // 승률 최고 / 거래당 수익 최고 / 거래당 수익이 플러스인 것 중 승률 최고
  window: 0 | 90 | 30 | 7; // 성적을 보는 기간 (일, 0 = 보관한 전 기간)
  minTrades: 30 | 100; // 그 기간 거래가 이만큼 이상인 기법만 믿음
  exit: 'any' | InvestorExit['kind']; // 선호하는 매도 방식
  btc: 'any' | 'bull'; // BTC 280일선 위일 때만 사는 기법만 쓸지
  topK: 1 | 3; // 동시에 쓰는 기법 수
  every: 1 | 7; // 다시 고르는 주기 (일)
  recency: 'flat' | 'recent'; // 기간 성적만 / 기간의 마지막 1/4 성적을 절반 비중으로 더 봄
  stable: 'no' | 'yes'; // 기간 마지막 1/4 성적이 기간 전체보다 나빠지는(꺾이는) 기법은 뺌
  memory: 'no' | 'yes'; // 자기가 최근 7일 실제로 써서 손해 본 기법은 안 씀
  // ── 종목·시점·돈 관리 (매수할 때 거름)
  liq: 'any' | 'big' | 'small'; // 24시간 거래대금 100억 이상만 / 50억 미만만
  pumped: 'ok' | 'avoid'; // 최근 24시간에 15% 넘게 오른 종목은 안 삼
  hours: 'all' | 'day' | 'night'; // 한국 시간 낮(09~21시)에만 / 밤(21~09시)에만 삼
  btcTrend: 'any' | 'notDown'; // BTC가 최근 24시간 3% 넘게 떨어졌으면 안 삼
  confirm: 'no' | 'yes'; // 같은 종목에 다른 매수 신호도 최근 3시간 안에 떠야 삼
  slots: 3 | 5 | 10; // 동시에 들고 있는 최대 종목 수 (한 종목 = 계좌의 1/slots)
  pause: 'no' | 'yes'; // 계좌가 최고점 대비 10% 넘게 빠져 있으면 새로 안 삼
};
const J_SPACE = {
  metric: ['win', 'mean', 'safe'], window: [0, 90, 30, 7], minTrades: [30, 100],
  exit: ['any', 'hold', 'tpsl', 'ma20'], btc: ['any', 'bull'], topK: [1, 3], every: [1, 7],
  recency: ['flat', 'recent'], stable: ['no', 'yes'], memory: ['no', 'yes'],
  liq: ['any', 'big', 'small'], pumped: ['ok', 'avoid'], hours: ['all', 'day', 'night'], btcTrend: ['any', 'notDown'],
  confirm: ['no', 'yes'], slots: [3, 5, 10], pause: ['no', 'yes'],
} as const;
type JDim = keyof typeof J_SPACE;
export const J_DIMS = Object.keys(J_SPACE) as JDim[];
export const J_COMBOS = J_DIMS.reduce((n, d) => n * J_SPACE[d].length, 1); // 판단 방식 조합 수
export const LIQ_BIG = 10_000_000_000, LIQ_SMALL = 5_000_000_000; // 24시간 거래대금 기준
export const PUMP_LIMIT = 0.15, BTC_DROP = -0.03, PAUSE_DD = -0.1, MEMORY_DAYS = 7, CONFIRM_BARS = 3;

export const judgmentKey = (j: Judgment) => J_DIMS.map((d) => `${d}=${j[d]}`).join('|');
export const METRIC_LABEL: Record<Judgment['metric'], string> = { win: '승률이 가장 높은', mean: '거래당 수익이 가장 큰', safe: '거래당 수익이 플러스인 것 중 승률이 가장 높은' };
export const windowLabel = (w: Judgment['window']) => (w === 0 ? '보관한 전 기간' : w === 90 ? '최근 3개월' : w === 30 ? '최근 1개월' : '최근 1주');
/** 판단 방식의 매수 쪽 조건만 짧게 (없으면 빈 배열). */
export function buyFilters(j: Judgment): string[] {
  return [
    j.liq === 'big' ? '거래대금 100억+ 종목만' : j.liq === 'small' ? '거래대금 50억 미만 종목만' : null,
    j.pumped === 'avoid' ? '24시간 15%+ 급등 종목 제외' : null,
    j.hours === 'day' ? '낮(09~21시)에만' : j.hours === 'night' ? '밤(21~09시)에만' : null,
    j.btcTrend === 'notDown' ? 'BTC 24시간 −3% 이하면 쉼' : null,
    j.confirm === 'yes' ? '다른 신호도 같이 떠야 삼' : null,
    `최대 ${j.slots}종목`,
    j.pause === 'yes' ? '계좌 −10%면 쉼' : null,
  ].filter((x): x is string => !!x);
}
/** 판단 방식을 한 문장으로. */
export function describeJudgment(j: Judgment) {
  const cond = [
    j.exit !== 'any' ? `${exitKindLabel[j.exit]} 방식만` : null, j.btc === 'bull' ? 'BTC 280일선 조건이 있는 것만' : null,
    j.recency === 'recent' ? '최근 성적 더 중시' : null, j.stable === 'yes' ? '꺾이는 기법 제외' : null, j.memory === 'yes' ? '최근 손해 본 기법 제외' : null,
  ].filter(Boolean).join(', ');
  return `${windowLabel(j.window)} 성적에서 ${METRIC_LABEL[j.metric]} 기법 ${j.topK}개를 골라 씀 (거래 ${j.minTrades}건 이상${cond ? `, ${cond}` : ''}) · ${j.every === 1 ? '매일' : '매주'} 다시 고름 · 매수: ${buyFilters(j).join(', ')}`;
}

export type Investor = { id: number; key: string; judgment: Judgment; generation: number; born: string; retired: string | null; parents: string | null };

// ── 매매 시뮬레이션 ───────────────────────────────────────

/** 종목 하나의 신호 배열: 매수 신호 + 거래대금 하한 + BTC 조건. */
export function signalArray(x: Ctx, signal: string, btc: Tech['btc'], bull: Map<string, boolean | null>, det: (key: string) => boolean[]): boolean[] {
  const main = det(signal);
  return x.s.bars.map((b, i) => main[i] && (btc === 'any' || bull.get(b.date) !== false));
}
export function detector(s: Series, x: Ctx) {
  const memo = new Map<string, boolean[]>();
  return (key: string) => {
    let a = memo.get(key);
    if (!a) {
      const sg = SIGNALS.find((q) => q.key === key)!;
      a = s.bars.map((_, i) => i > 0 && (s.avgValue20[i] ?? 0) >= SIGNAL_MIN_ADV && sg.detect(x, i));
      memo.set(key, a);
    }
    return a;
  };
}
export const exitSpec = (exit: InvestorExit) =>
  exit.kind === 'tpsl' ? { kind: 'tpsl' as const, tp: exit.tp, sl: exit.sl, maxDays: TPSL_MAX_HOURS / 24 }
  : exit.kind === 'hold' ? { kind: 'tpsl' as const, tp: Infinity, sl: 1, maxDays: exit.hours / 24 } // 정해진 기간 보유 = 익절·손절 없는 기간 청산
  : null;

/** 기법 하나를 종목 하나에 자금 제한 없이 적용 (기법 성적 계산용). 종목당 동시 1포지션, 진입 = 신호 다음 봉 시가. */
export function simulateInvestor(s: Series, signals: boolean[], exit: InvestorExit, btcOpen: Map<string, number>, btcLast: number): Trade[] {
  const { bars } = s;
  const out: Trade[] = [];
  const record = (sig: number, ent: number, exitIdx: number, exitPrice: number, open: boolean, btcExit: number | undefined) => {
    const adv = s.avgValue20[sig], e = bars[ent], b0 = btcOpen.get(e.date);
    const entryPrice = buyFill(e.open, slipFor(adv));
    out.push({
      market: s.market, signalDate: bars[sig].date, entryDate: e.date, entryPrice, exitDate: bars[exitIdx].date, exitPrice,
      ret: netReturn(entryPrice, exitPrice), btcRet: b0 != null && btcExit != null ? btcExit / b0 - 1 : null,
      days: (Date.parse(bars[exitIdx].date) - Date.parse(e.date)) / 86_400_000, open, adv, slip: slipFor(adv),
    });
  };
  const tp = exitSpec(exit);
  let i = 0;
  while (i < bars.length - 1) {
    if (!signals[i]) { i++; continue; }
    const sig = i, ent = i + 1, slip = slipFor(s.avgValue20[sig]);
    let done = false;
    for (let j = ent; j < bars.length; j++) {
      if (tp) {
        const hit = tpslCheck(bars, ent, j, tp, slip);
        if (hit === null || (hit === 'time' && j + 1 >= bars.length)) continue;
        if (hit === 'time') { record(sig, ent, j + 1, sellFill(bars[j + 1].open, slip), false, btcOpen.get(bars[j + 1].date)); i = j + 1; }
        else { record(sig, ent, j, hit.px, false, btcOpen.get(bars[j].date)); i = j; }
      } else {
        if (j + 1 >= bars.length || !exitSignal(s, j)) continue;
        record(sig, ent, j + 1, sellFill(bars[j + 1].open, slip), false, btcOpen.get(bars[j + 1].date));
        i = j + 1;
      }
      done = true;
      break;
    }
    if (!done) {
      const last = bars.length - 1;
      record(sig, ent, last, sellFill(bars[last].close, slip), true, btcLast);
      break;
    }
  }
  return out;
}

// ── 100만 원 계좌 ─────────────────────────────────────────

export type AcctTrade = {
  market: string; signalDate: string; entryDate: string;
  entryPrice: number; // 체결가 (슬리피지 반영)
  exitDate: string | null; exitPrice: number | null; // null = 보유 중
  stake: number; value: number; ret: number;
  reason: string; // 판 이유
  tech: string; // 이 거래에 쓴 기법 (techKey)
};
export type Account = {
  start: string; equity: number; cash: number; ret: number; mdd: number;
  trades: AcctTrade[]; // 최신 진입순
  curve: { date: string; v: number }[];
  closed: Agg;
};
/** day = 거래일 인덱스(신호일), c = 종목, i = 신호 봉, rank = 같은 날 우선순위(작을수록 먼저), tech·exit = 이 신호를 낸 기법. */
export type AcctEvent = { day: number; c: number; i: number; rank: number; tech: string; exit: InvestorExit };
type Pos = { c: number; ent: number; slip: number; qty: number; stake: number; signal: number; last: number; pending: string | null; tech: string; exit: InvestorExit };

/**
 * 신호 목록(신호일 순)으로 계좌 매매. 매일:
 * ① 전날 매도 결정분을 시가에 매도 ② 전날 신호를 시가에 매수(그날 판 종목은 안 삼) ③ 장중 익절·손절 / 종가로 매도 결정 ④ 종가로 평가.
 */
export function runAccount(series: Series[], idx: Map<string, number>[], days: string[], start: string, events: AcctEvent[], capital = CAPITAL, slots = SLOTS): Account {
  const fee = COST.fee;
  let cash = capital, peak = capital, mdd = 0, e = 0;
  const pos: Pos[] = [], trades: AcctTrade[] = [], curve: Account['curve'] = [];
  const book = (p: Pos, exitDate: string | null, px: number | null, value: number, reason: string) => {
    const s = series[p.c];
    trades.push({ market: s.market, signalDate: s.bars[p.signal].date, entryDate: s.bars[p.ent].date, entryPrice: p.stake / p.qty / (1 + fee), exitDate, exitPrice: px, stake: p.stake, value, ret: value / p.stake - 1, reason, tech: p.tech });
  };
  const sell = (p: Pos, j: number, px: number, reason: string) => {
    const value = p.qty * px * (1 - fee);
    cash += value;
    book(p, series[p.c].bars[j].date, px, value, reason);
    pos.splice(pos.indexOf(p), 1);
  };
  const found = days.findIndex((d) => d >= start);
  const d0 = found < 0 ? days.length : found; // 시작일이 데이터보다 뒤면(첫 매매일 전) 아직 거래 없음
  while (e < events.length && events[e].day < d0 - 1) e++;
  for (let d = d0; d < days.length; d++) {
    const date = days[d];
    const soldToday = new Set<number>();
    for (const p of [...pos]) {
      const j = idx[p.c].get(date);
      if (p.pending && j != null) { soldToday.add(p.c); sell(p, j, sellFill(series[p.c].bars[j].open, p.slip), p.pending); }
    }
    const cand: (AcctEvent & { adv: number })[] = [];
    for (; e < events.length && events[e].day <= d - 1; e++) {
      const ev = events[e];
      if (ev.day === d - 1) cand.push({ ...ev, adv: series[ev.c].avgValue20[ev.i] ?? 0 });
    }
    cand.sort((a, b) => a.rank - b.rank || b.adv - a.adv);
    const prevEquity = cash + pos.reduce((a, p) => a + p.qty * p.last, 0);
    for (const k of cand) {
      if (pos.length >= slots) break;
      if (soldToday.has(k.c) || pos.some((p) => p.c === k.c)) continue;
      const j = idx[k.c].get(date);
      if (j == null || j !== k.i + 1) continue;
      const stake = Math.min(cash, prevEquity / slots);
      if (stake < MIN_ORDER) break;
      const slip = slipFor(series[k.c].avgValue20[k.i]);
      const px = buyFill(series[k.c].bars[j].open, slip);
      cash -= stake;
      pos.push({ c: k.c, ent: j, slip, qty: stake / (px * (1 + fee)), stake, signal: k.i, last: series[k.c].bars[j].open, pending: null, tech: k.tech, exit: k.exit });
    }
    for (const p of [...pos]) {
      const j = idx[p.c].get(date);
      if (j == null || p.pending) continue;
      const s = series[p.c], spec = exitSpec(p.exit);
      p.last = s.bars[j].close;
      if (spec) {
        const hit = tpslCheck(s.bars, p.ent, j, spec, p.slip);
        if (hit === 'time') p.pending = p.exit.kind === 'hold' ? `${p.exit.hours}시간 보유 끝` : `${TPSL_MAX_HOURS}시간 지나 정리`;
        else if (hit) sell(p, j, hit.px, hit.kind === 'tp' ? '목표 이익 도달 (익절)' : '손절선 도달 (손절)');
      } else if (exitSignal(s, j)) p.pending = '종가가 20시간선 아래';
    }
    const v = cash + pos.reduce((a, p) => a + p.qty * p.last, 0);
    peak = Math.max(peak, v);
    mdd = Math.min(mdd, v / peak - 1);
    curve.push({ date, v });
  }
  for (const p of pos) {
    const s = series[p.c], j = s.bars.length - 1;
    book(p, null, null, p.qty * sellFill(s.bars[j].close, p.slip) * (1 - fee), p.pending ? `${p.pending} → 다음 날 시가에 팔 예정` : '보유 중');
  }
  trades.sort((a, b) => b.entryDate.localeCompare(a.entryDate) || a.market.localeCompare(b.market));
  const equity = curve.length ? curve[curve.length - 1].v : capital;
  const closed = agg(trades.filter((t) => t.exitDate).map((t) => t.ret)) ?? { n: 0, win: 0, mean: 0, trim: 0 };
  return { start, equity, cash, ret: equity / capital - 1, mdd, trades, curve, closed };
}

// ── DB: 등록부 · 기법 성적 ─────────────────────────────────

export function ensureInvestorTables(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS investors (
      id         INTEGER PRIMARY KEY,
      key        TEXT NOT NULL UNIQUE,  -- judgmentKey (같은 판단 방식은 한 명만)
      genome     TEXT NOT NULL,         -- JSON Judgment (판단 방식)
      generation INTEGER NOT NULL,
      born       TEXT NOT NULL,         -- 생긴 날 (그날 기준 마지막 일봉)
      retired    TEXT,                  -- 탈락한 날
      parents    TEXT                   -- 부모 투자자 id (쉼표)
    );
    DROP TABLE IF EXISTS technique_stats; -- 2026-11-30 주별 성적이 들어간 v2로 교체
    -- 매매 기법 목록의 과거 성적 (자금 제한 없이 모든 신호를 샀을 때). npm run league가 데이터 버전이 바뀔 때마다 다시 계산.
    CREATE TABLE IF NOT EXISTS technique_stats_v2 (
      key       TEXT PRIMARY KEY,       -- techKey
      tech      TEXT NOT NULL,          -- JSON Tech
      n INTEGER NOT NULL, win REAL, mean REAL, trim REAL,                 -- 전 기간
      test_n INTEGER NOT NULL, test_win REAL, test_mean REAL,             -- 최근 3개월
      recent_n INTEGER NOT NULL, recent_win REAL, recent_mean REAL,       -- 최근 1개월
      weekly    TEXT NOT NULL,          -- JSON [[주 번호(청산일 기준), 건수, 이익 건수, 수익률 합], ...] — 투자자가 그 시점까지의 성적만 보고 고르는 데 씀
      version   TEXT NOT NULL
    );
  `);
}

export function loadInvestors(db: DatabaseSync): Investor[] {
  ensureInvestorTables(db);
  return (db.prepare('SELECT * FROM investors ORDER BY id').all() as { id: number; key: string; genome: string; generation: number; born: string; retired: string | null; parents: string | null }[])
    .map(({ genome, ...r }) => ({ ...r, judgment: JSON.parse(genome) as Judgment }));
}

const insert = (db: DatabaseSync, j: Judgment, generation: number, born: string, parents: string | null) =>
  db.prepare('INSERT INTO investors (key, genome, generation, born, parents) VALUES (?, ?, ?, ?, ?)').run(judgmentKey(j), JSON.stringify(j), generation, born, parents);

/** 재현 가능한 난수 (세대 번호로 시드). */
function rng(seed: number) {
  let a = seed * 2654435761 >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const pickOf = <T,>(r: () => number, a: readonly T[]) => a[Math.floor(r() * a.length)];

/** 1세대: 판단 방식 전체 조합(768개)에서 POPULATION명을 겹치지 않게 뽑는다 (고정 시드). */
/** 1세대: 판단 방식 전체 조합(J_COMBOS개, 수백만)에서 POPULATION명을 겹치지 않게 무작위로 뽑는다 (고정 시드). */
function gen0(): Judgment[] {
  const r = rng(1), seen = new Set<string>(), out: Judgment[] = [];
  while (out.length < POPULATION) {
    const j = Object.fromEntries(J_DIMS.map((d) => [d, pickOf(r, J_SPACE[d] as readonly unknown[])])) as Judgment;
    const k = judgmentKey(j);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(j);
  }
  return out;
}

function mutate(j: Judgment, r: () => number): Judgment {
  const d = pickOf(r, J_DIMS);
  return { ...j, [d]: pickOf(r, (J_SPACE[d] as readonly unknown[]).filter((v) => v !== j[d])) } as Judgment;
}

// ── 매매 시작일 (설정 화면 /trading/config) ─────────────────────

export const getLeagueStart = (db: DatabaseSync) =>
  (db.prepare("SELECT value FROM paper_meta WHERE key = 'league_start'").get() as { value: string } | undefined)?.value ?? null;
export function setLeagueStart(date: string, path?: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) throw new Error('날짜 형식은 yyyy-mm-dd');
  const db = openDb(path);
  try {
    db.prepare("INSERT INTO paper_meta (key, value) VALUES ('league_start', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(date);
  } finally {
    db.close();
  }
}
export const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * 86_400_000).toISOString().slice(0, 10);
/** 투자자의 첫 매수 가능일 = max(생긴 다음 날, 매매 시작일). */
export const liveStartOf = (born: string, leagueStart: string | null) => {
  const b = addDays(born, 1);
  return leagueStart && leagueStart > b ? leagueStart : b;
};
/** 다음 선발일 = 이번 세대 첫 매수 가능일 + GEN_DAYS − 1. */
export const nextSelection = (born: string, leagueStart: string | null) => addDays(liveStartOf(born, leagueStart), GEN_DAYS - 1);
export const readLeagueStart = () => { const db = openDb(); try { return getLeagueStart(db); } finally { db.close(); } };

// ── 세대 관리 ─────────────────────────────────────────

export type GenLog = { action: 'seeded' | 'evolved' | 'wait'; generation: number; retired: number; born: number; next: string | null };

/** 매일 실행: 투자자가 없으면(또는 예전 형식이면) 1세대 생성, 세대 시작 후 GEN_DAYS 지났으면 선발·교체. */
export function runLeague(path?: string): GenLog {
  const db = openDb(path);
  try {
    ensureInvestorTables(db);
    const asOf = (db.prepare('SELECT MAX(date) AS d FROM candles').get() as { d: string }).d;
    const leagueStart = getLeagueStart(db);
    let all = loadInvestors(db);
    // 판단 방식의 선택지가 바뀌었으면(예: 2026-11-30 일봉 → 1시간봉) 1세대부터 다시 시작
    const valid = (j: Judgment) => J_DIMS.every((d) => (J_SPACE[d] as readonly unknown[]).includes(j[d]));
    if (all.some((x) => !valid(x.judgment))) {
      db.exec('DELETE FROM investors');
      // 투자자 번호가 1부터 다시 쓰이므로 예전 투자자의 기록도 함께 지움
      for (const t of ['league_daily', 'league_equity', 'league_picks', 'league_trades', 'league_reports', 'league_feedback']) try { db.exec(`DELETE FROM ${t}`); } catch { /* 아직 없는 표 */ }
      all = [];
    }
    if (all.length === 0) {
      db.exec('BEGIN');
      for (const j of gen0()) insert(db, j, 1, asOf, null);
      db.exec('COMMIT');
      return { action: 'seeded', generation: 1, retired: 0, born: POPULATION, next: nextSelection(asOf, leagueStart) };
    }
    const generation = Math.max(...all.map((x) => x.generation));
    const lastBorn = all.filter((x) => x.generation === generation)[0].born;
    const next = nextSelection(lastBorn, leagueStart);
    if (asOf < next) return { action: 'wait', generation, retired: 0, born: 0, next };

    // 순위 = 실시간 계좌 수익률
    const ranked = computeLeague().rows.filter((x) => !x.inv.retired && x.live.closed.n >= SELECT_MIN_TRADES).sort((a, b) => b.live.ret - a.live.ret);
    const half = Math.floor(ranked.length / 2);
    const top = ranked.slice(0, ranked.length - half), bottom = ranked.slice(ranked.length - half);
    const r = rng(generation + 1);
    const known = new Set(all.map((x) => x.key));
    db.exec('BEGIN');
    for (const x of bottom) db.prepare('UPDATE investors SET retired = ? WHERE id = ?').run(asOf, x.inv.id);
    let born = 0;
    for (let k = 0; k < bottom.length && top.length > 0; k++) {
      for (let tries = 0; tries < 50; tries++) {
        const a = pickOf(r, top).inv, b = pickOf(r, top).inv;
        let j = Object.fromEntries(J_DIMS.map((d) => [d, (r() < 0.5 ? a : b).judgment[d]])) as Judgment;
        if (r() < 0.5 || known.has(judgmentKey(j))) j = mutate(j, r);
        if (known.has(judgmentKey(j))) continue;
        known.add(judgmentKey(j));
        insert(db, j, generation + 1, asOf, a.id === b.id ? `${a.id}` : `${a.id},${b.id}`);
        born++;
        break;
      }
    }
    db.exec('COMMIT');
    return { action: 'evolved', generation: generation + 1, retired: bottom.length, born, next: nextSelection(asOf, leagueStart) };
  } finally {
    db.close();
  }
}

// ── 성적 ─────────────────────────────────────────────

export type Agg = { n: number; win: number; mean: number; trim: number };
function agg(rets: number[]): Agg | null {
  const n = rets.length;
  if (!n) return null;
  const s = [...rets].sort((a, b) => a - b), keep = s.slice(0, n - Math.floor(n * 0.01));
  return { n, win: rets.filter((x) => x > 0).length / n, mean: rets.reduce((a, b) => a + b, 0) / n, trim: keep.reduce((a, b) => a + b, 0) / keep.length };
}
const weekOf = (date: string) => Math.floor(Date.parse(date) / 86_400_000 / 7);

const dataVersion = () => `1h:${loadUniverse1h().asOf.slice(0, 10)}`; // 하루 한 번만 다시 계산 (매시 계산하면 매수가 늦어짐)

/** 매매 기법 목록 전체의 과거 성적(전 기간·구간별·주별)을 계산해 DB에 저장 (데이터 버전이 같으면 건너뜀). */
export function refreshTechniqueStats(path?: string): { computed: boolean; count: number; ms: number } {
  const t0 = Date.now();
  const db = openDb(path);
  try {
    ensureInvestorTables(db);
    const version = dataVersion();
    const have = db.prepare('SELECT COUNT(*) AS n, MIN(version) AS v FROM technique_stats_v2').get() as { n: number; v: string | null };
    if (have.n === CATALOG.length && have.v === version) return { computed: false, count: have.n, ms: Date.now() - t0 };
    const u = loadUniverse1h(), asOf = u.asOf;
    const testFrom = addDays(asOf, -90), recentFrom = addDays(asOf, -30);
    const acc = CATALOG.map(() => ({ all: [] as number[], test: [] as number[], recent: [] as number[], weekly: new Map<number, [number, number, number]>() }));
    for (const s of u.series) {
      if (s.bars.length < 30) continue;
      const x = ctxOf(s), det = detector(s, x);
      const sigCache = new Map<string, boolean[]>();
      CATALOG.forEach((t, k) => {
        const sk = `${t.signal}|${t.btc}`;
        let sig = sigCache.get(sk);
        if (!sig) { sig = signalArray(x, t.signal, t.btc, u.bull, det); sigCache.set(sk, sig); }
        const a = acc[k];
        for (const tr of simulateInvestor(s, sig, t.exit, u.btcOpen, u.btcLast)) {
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
    db.exec('BEGIN');
    db.exec('DELETE FROM technique_stats_v2');
    const ins = db.prepare('INSERT INTO technique_stats_v2 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    CATALOG.forEach((t, k) => {
      const a = agg(acc[k].all), te = agg(acc[k].test), r = agg(acc[k].recent);
      const weekly = [...acc[k].weekly].sort((p, q) => p[0] - q[0]).map(([w, c]) => [w, c[0], c[1], Number(c[2].toFixed(6))]);
      ins.run(techKey(t), JSON.stringify(t), a?.n ?? 0, a?.win ?? null, a?.mean ?? null, a?.trim ?? null, te?.n ?? 0, te?.win ?? null, te?.mean ?? null, r?.n ?? 0, r?.win ?? null, r?.mean ?? null, JSON.stringify(weekly), version);
    });
    db.exec('COMMIT');
    return { computed: true, count: CATALOG.length, ms: Date.now() - t0 };
  } finally {
    db.close();
  }
}

export type TechniqueStat = {
  key: string; tech: Tech; n: number; win: number | null; mean: number | null; trim: number | null;
  test_n: number; test_win: number | null; test_mean: number | null; recent_n: number; recent_win: number | null; recent_mean: number | null;
  weekly: [number, number, number, number][];
};
let statCache: { version: string; rows: TechniqueStat[] } | null = null;
export function loadTechniqueStats(): TechniqueStat[] {
  const db = openDb();
  try {
    ensureInvestorTables(db);
    const v = (db.prepare('SELECT MIN(version) AS v, COUNT(*) AS n FROM technique_stats_v2').get() as { v: string | null; n: number });
    const version = `${v.v}:${v.n}`;
    if (statCache?.version === version) return statCache.rows;
    const rows = (db.prepare('SELECT * FROM technique_stats_v2').all() as (Omit<TechniqueStat, 'tech' | 'weekly'> & { tech: string; weekly: string })[])
      .map((r) => ({ ...r, tech: JSON.parse(r.tech) as Tech, weekly: JSON.parse(r.weekly) as TechniqueStat['weekly'] }));
    statCache = { version, rows };
    return rows;
  } finally {
    db.close();
  }
}

/** 주별 성적 누적합 — 어떤 날짜 D 직전까지의 기간 성적을 바로 구한다 (D가 속한 주는 제외 = 그때 이미 끝난 거래만). */
export function prefixer(stats: TechniqueStat[]) {
  let w0 = Infinity, w1 = -Infinity;
  for (const s of stats) for (const [w] of s.weekly) { w0 = Math.min(w0, w); w1 = Math.max(w1, w); }
  if (!Number.isFinite(w0)) { w0 = 0; w1 = 0; }
  const W = w1 - w0 + 2;
  const P = stats.map((s) => {
    const n = new Float64Array(W), win = new Float64Array(W), sum = new Float64Array(W);
    for (const [w, c, k, r] of s.weekly) { n[w - w0 + 1] += c; win[w - w0 + 1] += k; sum[w - w0 + 1] += r; }
    for (let i = 1; i < W; i++) { n[i] += n[i - 1]; win[i] += win[i - 1]; sum[i] += sum[i - 1]; }
    return { n, win, sum };
  });
  const at = (w: number) => Math.max(0, Math.min(W - 1, w - w0 + 1)) - 1; // w주 직전까지 누적 인덱스 (−1 = 없음)
  return (k: number, fromDate: string | null, toDate: string) => {
    const hi = at(weekOf(toDate)), lo = fromDate ? at(weekOf(fromDate)) : -1;
    const g = (a: Float64Array, i: number) => (i < 0 ? 0 : a[i]);
    const n = g(P[k].n, hi) - g(P[k].n, lo);
    return n > 0 ? { n, win: (g(P[k].win, hi) - g(P[k].win, lo)) / n, mean: (g(P[k].sum, hi) - g(P[k].sum, lo)) / n } : null;
  };
}

/** 판단 방식 j로 date 시점에 고르는 기법 (그 전에 끝난 거래 성적만 봄). */
/**
 * 판단 방식 j로 date 시점에 고르는 기법 (그 전에 끝난 거래 성적만 봄).
 * exclude = 자기가 최근 실제로 써서 손해 본 기법(memory 판단일 때 엔진이 넘김).
 */
export function choose(j: Judgment, stats: TechniqueStat[], perf: ReturnType<typeof prefixer>, date: string, exclude?: Set<string>): { k: number; n: number; win: number; mean: number }[] {
  const days = j.window || 365;
  const from = j.window ? addDays(date, -j.window) : null;
  const tail = addDays(date, -Math.max(7, Math.round(days / 4))); // 기간의 마지막 1/4
  const cand: { k: number; n: number; win: number; mean: number; score: number }[] = [];
  stats.forEach((s, k) => {
    if (j.exit !== 'any' && s.tech.exit.kind !== j.exit) return;
    if (j.btc === 'bull' && s.tech.btc !== 'bull') return;
    if (j.memory === 'yes' && exclude?.has(s.key)) return;
    const p = perf(k, from, date);
    if (!p || p.n < j.minTrades) return;
    const q = j.recency === 'recent' || j.stable === 'yes' ? perf(k, tail, date) : null;
    const val = (x: { win: number; mean: number }) => (j.metric === 'mean' ? x.mean : x.win);
    if (j.stable === 'yes' && (!q || val(q) < val(p) - (j.metric === 'mean' ? 0.005 : 0.05))) return; // 최근이 꺾임
    const mean = j.recency === 'recent' && q ? (p.mean + q.mean) / 2 : p.mean;
    const win = j.recency === 'recent' && q ? (p.win + q.win) / 2 : p.win;
    if (j.metric === 'safe' && mean <= 0) return;
    cand.push({ k, n: p.n, win, mean, score: j.metric === 'mean' ? mean : win });
  });
  cand.sort((a, b) => b.score - a.score || b.mean - a.mean || b.n - a.n);
  return cand.slice(0, j.topK).map((c) => ({ k: c.k, n: c.n, win: c.win, mean: c.mean }));
}

export type Pick = { from: string; techs: { key: string; tech: Tech; n: number; win: number; mean: number }[] };
export type LeagueRow = {
  inv: Investor;
  live: Account; livePicks: Pick[]; // 매매 시작일부터 100만 원 (실시간 엔진 기록) — 투자자 성적은 이것만 (2026-11-30 사용자)
  now: Pick; // 지금(다음 매매일 기준) 고르는 기법
  liveDays: number;
  passed: boolean;
};

type BaseRow = { inv: Investor; nowFallback: Pick };
let cache: { u: unknown; reg: string; base: BaseRow[]; asOf: string; leagueStart: string | null; techs: Map<string, TechniqueStat> } | null = null;

/** 투자자별 실시간 계좌 (매매 시작일부터). 무거운 부분(지금 고르는 기법)은 데이터·등록부·기법 성적·시작일이 바뀔 때까지 메모리에 보관. */
export function computeLeague(): { rows: LeagueRow[]; asOf: string } {
  const u = loadUniverse1h(), asOf = u.asOf;
  const db = openDb();
  let invs: Investor[], leagueStart: string | null;
  try { invs = loadInvestors(db).filter((x) => 'metric' in x.judgment); leagueStart = getLeagueStart(db); } finally { db.close(); }
  const stats = loadTechniqueStats();
  const reg = `${leagueStart}|${stats.length}:${stats[0]?.n}|` + invs.map((x) => `${x.id}:${x.retired ?? ''}`).join(',');
  if (cache && cache.u === u && cache.reg === reg) return assemble(cache);

  const perf = prefixer(stats);
  const toPick = (from: string, ch: ReturnType<typeof choose>): Pick => ({ from, techs: ch.map((c) => ({ key: stats[c.k].key, tech: stats[c.k].tech, n: c.n, win: c.win, mean: c.mean })) });

  const nextDay = addDays(asOf, 1);
  // 매매 시작 전이거나 엔진 기록이 아직 없을 때 보여줄 "지금 고르는 기법"
  const base = invs.map((inv) => ({ inv, nowFallback: toPick(nextDay, choose(inv.judgment, stats, perf, nextDay)) }));
  cache = { u, reg, base, asOf, leagueStart, techs: new Map(stats.map((s) => [s.key, s])) };
  return assemble(cache);
}

/** 실시간 계좌는 실시간 매매 엔진(lib/live.mts)이 DB에 남긴 체결로 매번 새로 계산 (일봉 가정 없음). */
function assemble(c: NonNullable<typeof cache>): { rows: LeagueRow[]; asOf: string } {
  const today = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
  const startOf = (id: number) => liveStartOf(c.base.find((b) => b.inv.id === id)?.inv.born ?? today, c.leagueStart);
  const { accounts, picks } = loadLiveAccounts(startOf);
  const rows = c.base.map(({ inv, nowFallback }) => {
    const start = startOf(inv.id);
    const live = accounts.get(inv.id) ?? emptyAccount(start);
    const livePicks: Pick[] = (picks.get(inv.id) ?? []).filter((p) => p.date >= kstStartKey(start)).map((p) => ({
      from: p.date, techs: p.keys.map((k) => c.techs.get(k)).filter((t): t is TechniqueStat => !!t).map((t) => ({ key: t.key, tech: t.tech, n: t.n, win: t.win ?? 0, mean: t.mean ?? 0 })),
    }));
    const liveDays = Math.max(0, Math.round((Date.parse(inv.retired ?? today) - Date.parse(start)) / 86_400_000) + 1);
    const cl = live.closed;
    return {
      inv, live, livePicks, now: livePicks.at(-1) ?? nowFallback,
      liveDays, passed: liveDays >= PASS_DAYS && cl.n >= PASS_TRADES && live.ret > 0 && cl.mean > 0 && cl.trim > 0,
    };
  });
  return { rows, asOf: c.asOf };
}

// ── 매일 순위 기록 (수익 순위 · 승률 순위) ──────────────────────
export const WIN_RANK_MIN = 5; // 승률 순위에 넣는 최소 끝난 거래 수

export type DailyRank = { date: string; investor_id: number; equity: number; ret: number; closed_n: number; win: number | null; rank_ret: number; rank_win: number | null };

function ensureDaily(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS league_daily (
    date TEXT NOT NULL, investor_id INTEGER NOT NULL,
    equity REAL NOT NULL, ret REAL NOT NULL, closed_n INTEGER NOT NULL, win REAL,
    rank_ret INTEGER NOT NULL, rank_win INTEGER,          -- 수익 순위, 승률 순위(끝난 거래 WIN_RANK_MIN건 이상만)
    PRIMARY KEY (date, investor_id)
  )`);
}

/** 오늘(데이터 기준일) 활동 중 투자자의 실시간 계좌 순위를 기록. 같은 날 다시 돌리면 덮어씀. */
export function saveDailyRanks(rows: LeagueRow[], asOf: string, path?: string) {
  const active = rows.filter((x) => !x.inv.retired);
  const byRet = [...active].sort((a, b) => b.live.ret - a.live.ret || a.inv.id - b.inv.id);
  const byWin = active.filter((x) => x.live.closed.n >= WIN_RANK_MIN).sort((a, b) => b.live.closed.win - a.live.closed.win || b.live.closed.n - a.live.closed.n);
  const rr = new Map(byRet.map((x, k) => [x.inv.id, k + 1])), rw = new Map(byWin.map((x, k) => [x.inv.id, k + 1]));
  const db = openDb(path);
  try {
    ensureDaily(db);
    db.exec('BEGIN');
    db.prepare('DELETE FROM league_daily WHERE date = ?').run(asOf);
    const ins = db.prepare('INSERT INTO league_daily VALUES (?,?,?,?,?,?,?,?)');
    for (const x of active) ins.run(asOf, x.inv.id, x.live.equity, x.live.ret, x.live.closed.n, x.live.closed.n ? x.live.closed.win : null, rr.get(x.inv.id)!, rw.get(x.inv.id) ?? null);
    db.exec('COMMIT');
  } finally {
    db.close();
  }
}

/** 가장 최근 기록일과 그 전 기록일의 순위 (순위 변화 표시용). */
export function loadDailyRanks(): { date: string | null; prevDate: string | null; today: Map<number, DailyRank>; prev: Map<number, DailyRank> } {
  const db = openDb();
  try {
    ensureDaily(db);
    const dates = (db.prepare('SELECT DISTINCT date FROM league_daily ORDER BY date DESC LIMIT 2').all() as { date: string }[]).map((r) => r.date);
    const load = (d?: string) => new Map(d ? (db.prepare('SELECT * FROM league_daily WHERE date = ?').all(d) as DailyRank[]).map((r) => [r.investor_id, r]) : []);
    return { date: dates[0] ?? null, prevDate: dates[1] ?? null, today: load(dates[0]), prev: load(dates[1]) };
  } finally {
    db.close();
  }
}
