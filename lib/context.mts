import { openDb } from './db.mts';
import { ensureLive, kstStartKey, type LiveTrade } from './live.mts';
import {
  computeLeague, choose, describeJudgment, describeTech, loadTechniqueStats, prefixer, shortTech, windowLabel, METRIC_LABEL, exitKindLabel,
  CAPITAL, MIN_ORDER, MEMORY_DAYS, PUMP_LIMIT, BTC_DROP, CONFIRM_BARS, PAUSE_DD, TPSL_MAX_HOURS, GEN_DAYS, SELECT_MIN_TRADES, PASS_DAYS, PASS_TRADES, readLeagueStart, liveStartOf,
  type InvestorExit, type Judgment,
} from './investors.mts';
import { loadRoundTable } from './roundtable.mts';
import { getUniverse } from './techniques.mts';

// 투자자 context (2026-11-30 사용자: 각 투자자가 인지하는 정보를 사람·AI가 똑같이 이해할 수 있게).
//   투자자가 판단·매매할 때 쓰는 것만 담는다: 자기 판단 방식, 규칙, 계좌, 보유, 지금 고른 기법과 그 근거 성적,
//   자기 기준으로 본 기법 후보 순위, 최근 거래, 원형 탁자 피드백. 숫자는 원·비율(0.05 = 5%) 그대로, 시각은 ISO(UTC)와 KST를 함께.

const kst = (iso: string) => new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().replace('T', ' ').slice(0, 16) + ' KST';
const r4 = (x: number | null | undefined) => (x == null ? null : Math.round(x * 10_000) / 10_000);
const won = (x: number) => Math.round(x);

function exitText(e: InvestorExit) {
  return e.kind === 'hold' ? `산 뒤 ${e.hours}시간이 지난 1시간봉 마감 때 현재가로 매도`
    : e.kind === 'tpsl' ? `현재가가 매수 기준가의 +${e.tp * 100}%에 닿으면 즉시 이익 실현, −${e.sl * 100}%에 닿으면 즉시 손절, 최대 ${TPSL_MAX_HOURS}시간`
    : '1시간봉 종가가 20시간 이동평균 아래로 마감하면 현재가로 매도';
}

export function buildContext(id: number) {
  const { rows, asOf } = computeLeague();
  const row = rows.find((r) => r.inv.id === id);
  if (!row) return null;
  const { inv, live } = row;
  const j: Judgment = inv.judgment;
  const start = liveStartOf(inv.born, readLeagueStart());
  const { names } = getUniverse();
  const nm = (m: string) => names.get(m) ?? m;

  // 보유: 엔진 기록 원본 (익절·손절가 포함)
  const db = openDb();
  let open: LiveTrade[], prices: Map<string, { price: number; at: string }>;
  try {
    ensureLive(db);
    open = db.prepare('SELECT * FROM league_trades WHERE investor_id = ? AND exit_at IS NULL AND entry_bar >= ? ORDER BY entry_at').all(id, kstStartKey(start)) as LiveTrade[];
    prices = new Map((db.prepare('SELECT market, price, at FROM live_prices').all() as { market: string; price: number; at: string }[]).map((p) => [p.market, p]));
  } finally {
    db.close();
  }

  // 자기 기준으로 본 지금의 기법 후보 (상위 10개) — 고를 때 보는 것과 같은 계산
  const stats = loadTechniqueStats();
  const now = new Date().toISOString().slice(0, 13) + ':00Z';
  const ranked = choose({ ...j, topK: 10 as Judgment['topK'] }, stats, prefixer(stats), now);
  // 계보: 부모 → 조부모 … (세대가 쌓일수록 길어짐). 탈락한 조상도 포함 — 어떤 판단이 살아남았고 탈락했는지가 context가 된다.
  const byId = new Map(rows.map((r) => [r.inv.id, r]));
  const lineage: { id: number; depth: number; generation: number; status: string; return: number | null; closedTrades: number; judgment: string }[] = [];
  const seen = new Set<number>();
  const walk = (ids: number[], depth: number) => {
    for (const pid of ids) {
      if (seen.has(pid)) continue;
      seen.add(pid);
      const p = byId.get(pid);
      if (!p) continue;
      lineage.push({ id: pid, depth, generation: p.inv.generation, status: p.inv.retired ? `${p.inv.retired} 탈락` : '활동 중', return: r4(p.live.ret), closedTrades: p.live.closed.n, judgment: describeJudgment(p.inv.judgment) });
      if (p.inv.parents) walk(p.inv.parents.split(',').map(Number), depth + 1);
    }
  };
  if (inv.parents) walk(inv.parents.split(',').map(Number), 1);
  const rt = loadRoundTable();
  const mine = (f: { from_id: number; to_id: number }) => f.from_id === id || f.to_id === id;

  return {
    schema: 'bt.investor-context.v1',
    generatedAt: new Date().toISOString(),
    dataAsOf: { lastClosedHourBar: asOf, kst: asOf.includes('T') ? kst(asOf) : asOf },
    investor: {
      id, generation: inv.generation, born: inv.born, retired: inv.retired, parents: inv.parents ? inv.parents.split(',').map(Number) : [],
      status: inv.retired ? '탈락' : row.passed ? '최종 후보' : '활동 중',
    },
    judgment: {
      summary: describeJudgment(j),
      raw: j,
      meaning: {
        metric: `${METRIC_LABEL[j.metric]} 기법을 고른다`,
        window: `${windowLabel(j.window)}에 끝난 거래의 성적만 본다 (고르는 시점 이전 주까지)`,
        minTrades: `그 기간 거래가 ${j.minTrades}건 이상인 기법만 믿는다`,
        exit: j.exit === 'any' ? '매도 방식은 가리지 않는다' : `매도 방식이 '${exitKindLabel[j.exit]}'인 기법만 쓴다`,
        btc: j.btc === 'bull' ? 'BTC가 280일 평균선 위일 때만 사는 기법만 쓴다' : 'BTC 조건은 가리지 않는다',
        topK: `동시에 기법 ${j.topK}개를 쓰고, 같은 시각 신호가 겹치면 순위가 높은 기법 → 거래대금 큰 종목 순`,
        every: j.every === 1 ? '매일 다시 고른다' : '매주 다시 고른다',
        recency: j.recency === 'recent' ? '기간의 마지막 1/4 성적을 절반 비중으로 더 본다' : '기간 성적을 고르게 본다',
        stable: j.stable === 'yes' ? '기간 마지막 1/4 성적이 기간 전체보다 나빠진(꺾인) 기법은 뺀다' : '최근에 꺾였는지는 따지지 않는다',
        memory: j.memory === 'yes' ? `자기가 최근 ${MEMORY_DAYS}일 실제로 써서 손해 본 기법은 고르지 않는다` : '자기 실제 거래 결과는 고를 때 따지지 않는다',
        liq: j.liq === 'big' ? '24시간 거래대금 100억 원 이상 종목만 산다' : j.liq === 'small' ? '24시간 거래대금 50억 원 미만 종목만 산다' : '거래대금 크기는 가리지 않는다 (최소 5억 원은 모든 기법 공통)',
        pumped: j.pumped === 'avoid' ? `최근 24시간 ${PUMP_LIMIT * 100}% 넘게 오른 종목은 사지 않는다` : '최근 급등 여부는 따지지 않는다',
        hours: j.hours === 'day' ? '한국 시간 09~21시 봉 마감에만 산다' : j.hours === 'night' ? '한국 시간 21~09시 봉 마감에만 산다' : '시간대 상관없이 산다',
        btcTrend: j.btcTrend === 'notDown' ? `BTC가 최근 24시간 ${Math.abs(BTC_DROP) * 100}% 넘게 떨어졌으면 사지 않는다` : 'BTC 단기 흐름은 따지지 않는다',
        confirm: j.confirm === 'yes' ? `같은 종목에 다른 매수 신호도 최근 ${CONFIRM_BARS}시간 안에 떠야 산다` : '신호 하나로 산다',
        slots: `동시에 최대 ${j.slots}종목, 한 종목에 계좌의 1/${j.slots}까지`,
        pause: j.pause === 'yes' ? `계좌가 최고점 대비 ${Math.abs(PAUSE_DD) * 100}% 넘게 빠져 있으면 새로 사지 않는다` : '계좌가 빠져도 계속 산다',
      },
    },
    rules: {
      timeframe: '1시간봉 (매시 정각 마감 직후 판정)',
      tradingStart: { date: start, utc: kstStartKey(start) },
      capital: CAPITAL, maxHoldings: j.slots, perPosition: `매수 직전 계좌 평가액의 1/${j.slots} (현금이 모자라면 남은 현금)`, minOrder: MIN_ORDER,
      entry: '고른 기법의 매수 신호가 마감된 1시간봉에서 뜨면 그 순간 업비트 현재가 + 슬리피지로 매수 (이미 보유 중이거나 이번 시각에 판 종목은 제외)',
      costs: '수수료 0.05%(매수·매도 각각) + 거래대금별 슬리피지 0.1~0.5%(매수·매도 각각)',
      selection: `${GEN_DAYS}일마다 실시간 거래 ${SELECT_MIN_TRADES}건 이상 투자자 중 계좌 수익률 하위 절반 탈락`,
      finalCandidate: `실시간 ${PASS_DAYS}일·끝난 거래 ${PASS_TRADES}건 이상 + 계좌 수익 > 0 + 거래당 평균 > 0 + 상위 1% 제외 평균 > 0`,
      feedback: '원형 탁자 피드백은 기록만 하며 판단에 반영하지 않는다',
    },
    account: {
      equity: won(live.equity), cash: won(live.cash), return: r4(live.ret), maxDrawdown: r4(live.mdd),
      closedTrades: { count: live.closed.n, winRate: live.closed.n ? r4(live.closed.win) : null, avgReturn: live.closed.n ? r4(live.closed.mean) : null },
      daysSinceStart: row.liveDays,
    },
    holdings: open.map((t) => {
      const p = prices.get(t.market), exit = JSON.parse(t.exit) as InvestorExit;
      const value = t.qty * (p?.price ?? t.base_price) * (1 - t.slip) * (1 - 0.0005);
      return {
        market: t.market, name: nm(t.market), boughtAt: t.entry_at, boughtAtKst: kst(t.entry_at), signalBar: t.signal_date,
        technique: shortTech(stats.find((s) => s.key === t.tech)?.tech ?? { signal: t.tech.split('|')[0], exit, btc: 'any' }), techniqueKey: t.tech,
        stake: won(t.stake), basePrice: t.base_price, fillPrice: t.entry_price, currentPrice: p?.price ?? null, priceAt: p?.at ?? null,
        valueIfSoldNow: won(value), return: r4(value / t.stake - 1),
        exitRule: exitText(exit), takeProfitPrice: t.tp_px, stopLossPrice: t.sl_px,
      };
    }),
    currentPicks: row.now.techs.map((t, k) => ({
      rank: k + 1, techniqueKey: t.key, name: shortTech(t.tech), rule: { ...describeTech(t.tech), exitDetail: exitText(t.tech.exit) },
      evidenceWhenPicked: { trades: Math.round(t.n), winRate: r4(t.win), avgReturn: r4(t.mean) }, pickedAt: row.now.from,
    })),
    candidatesNow: ranked.map((c, k) => ({ rank: k + 1, techniqueKey: stats[c.k].key, name: shortTech(stats[c.k].tech), trades: Math.round(c.n), winRate: r4(c.win), avgReturn: r4(c.mean) })),
    recentClosedTrades: live.trades.filter((t) => t.exitDate).slice(0, 20).map((t) => ({
      market: t.market, name: nm(t.market), bought: t.entryDate, sold: t.exitDate, technique: t.tech, stake: won(t.stake), received: won(t.value), return: r4(t.ret), reason: t.reason,
    })),
    lineage,
    roundTable: rt.date ? {
      date: rt.date,
      myReport: rt.reports.get(id) ?? null,
      feedbackGiven: rt.feedback.filter((f) => f.from_id === id).map((f) => ({ to: f.to_id, text: f.text })),
      feedbackReceived: rt.feedback.filter((f) => f.to_id === id).map((f) => ({ from: f.from_id, text: f.text })),
      involved: rt.feedback.filter(mine).length,
    } : null,
  };
}

export type InvestorContext = NonNullable<ReturnType<typeof buildContext>>;
