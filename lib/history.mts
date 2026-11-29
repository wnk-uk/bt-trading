import { getPaperState, PAPER_LABEL } from './paper.mts';
import { getTechniqueTrades, getUniverse, PAPER_TECHNIQUE, TECHNIQUES } from './techniques.mts';
import { explainTrade, type Explain } from './explain.mts';
import { netReturn, sellFill, type Trade } from './strategy.mts';
import { stakeFor } from './sizing.mts';

// 매매 히스토리: 실시간 가상매매 기록 + 모든 기법의 과거 가상매매 거래를 한 목록으로.
export type HistorySource = 'live' | 'sim';
export type HistoryRow = {
  source: HistorySource;
  techniqueKey: string;
  label: string; // 기법 이름 (실시간이면 가상매매 변형 이름)
  market: string;
  signalDate: string;
  entryDate: string | null; // null = 진입 대기
  entryPrice: number | null;
  exitDate: string | null; // null = 보유 중 (또는 진입 대기)
  exitPrice: number | null; // 보유 중이면 마지막 종가에 지금 판다고 가정한 체결가
  ret: number | null; // 비용 차감 순수익률 (보유 중이면 평가)
  btcRet: number | null;
  closed: boolean;
  href: string;
  adv: number | null; // 신호일 20일 평균 거래대금
  slip: number; // 편도 슬리피지
  mcap: number | null | undefined; // 실시간: 신호 시점 시총(null=확인 안 됨) · 과거: undefined(반영 안 함)
  stake: number; // 투입액 (lib/sizing.mts)
  pnl: number | null; // 손익(원) = 투입액 × 순수익률
};

export function getHistory(): { rows: HistoryRow[]; asOf: string; names: Map<string, string> } {
  const { u, asOf, names } = getUniverse();
  const paper = getPaperState();
  const live: HistoryRow[] = paper.rows.map((r) => {
    const closed = r.ret != null;
    const cur = paper.lastClose.get(r.market);
    const exitPrice = closed ? r.exit_price : r.entry_price && cur ? sellFill(cur, r.slip!) : null;
    const ret = closed ? r.ret : r.entry_price && exitPrice ? netReturn(r.entry_price, exitPrice) : null;
    return {
      source: 'live',
      techniqueKey: PAPER_TECHNIQUE[r.variant],
      label: PAPER_LABEL[r.variant],
      market: r.market,
      signalDate: r.signal_date,
      entryDate: r.entry_date,
      entryPrice: r.entry_price,
      exitDate: closed ? r.exit_date : null,
      exitPrice,
      ret,
      btcRet: r.btc_entry ? (closed ? (r.btc_exit ? r.btc_exit / r.btc_entry - 1 : null) : u.btcLast / r.btc_entry - 1) : null,
      closed,
      href: `/trade?id=${r.id}`,
      adv: r.adv,
      slip: r.slip!,
      mcap: r.mcap,
      stake: r.stake!,
      pnl: ret != null ? r.stake! * ret : null,
    };
  });
  const sim: HistoryRow[] = TECHNIQUES.flatMap((t) =>
    getTechniqueTrades(t.key)!.trades.map((x) => ({
      source: 'sim' as const,
      techniqueKey: t.key,
      label: t.name.split(' (')[0],
      market: x.market,
      signalDate: x.signalDate,
      entryDate: x.entryDate,
      entryPrice: x.entryPrice,
      exitDate: x.open ? null : x.exitDate,
      exitPrice: x.exitPrice,
      ret: x.ret,
      btcRet: x.btcRet,
      closed: !x.open,
      href: `/trade?${new URLSearchParams({ t: t.key, m: x.market, s: x.signalDate })}`,
      adv: x.adv,
      slip: x.slip,
      mcap: undefined,
      stake: stakeFor(x.adv),
      pnl: stakeFor(x.adv) * x.ret,
    })),
  );
  const rows = [...live, ...sim].sort((a, b) => b.signalDate.localeCompare(a.signalDate) || (a.source === b.source ? 0 : a.source === 'live' ? -1 : 1) || a.market.localeCompare(b.market));
  return { rows, asOf, names };
}

/** 화면에 보이는 행만 진입·청산 이유 한 줄씩 계산. */
export function reasonsFor(rows: HistoryRow[]): { entry: string; flow: Explain['flow'] | null }[] {
  const { u } = getUniverse();
  const byMarket = new Map(u.series.map((s) => [s.market, s]));
  const btc = byMarket.get('KRW-BTC')!;
  return rows.map((r) => {
    const s = byMarket.get(r.market);
    const t = TECHNIQUES.find((x) => x.key === r.techniqueKey)!;
    if (!s) return { entry: '', flow: null };
    const ex = explainTrade(t.how, s, btc, { signalDate: r.signalDate, entryDate: r.entryDate, exitDate: r.exitDate, closed: r.closed });
    return { entry: ex.summary, flow: ex.flow };
  });
}

/** summarize()용 형태로 (청산 완료만 통계에 들어감). */
export const asTrades = (rows: HistoryRow[]): Trade[] =>
  rows
    .filter((r) => r.closed && r.ret != null)
    .map((r) => ({
      market: r.market, signalDate: r.signalDate, entryDate: r.entryDate!, entryPrice: r.entryPrice!, exitDate: r.exitDate!, exitPrice: r.exitPrice!,
      ret: r.ret!, btcRet: r.btcRet, days: (Date.parse(r.exitDate!) - Date.parse(r.entryDate!)) / 86_400_000, open: false, adv: r.adv, slip: r.slip,
    }));

/** 투입액 기준 (청산 거래): 총 투입 · 총 손익 · 금액가중 수익률. 동시 보유 자금 한도는 따지지 않음. */
export function moneyStats(rows: HistoryRow[]) {
  const c = rows.filter((r) => r.closed && r.pnl != null);
  const stake = c.reduce((a, r) => a + r.stake, 0), pnl = c.reduce((a, r) => a + r.pnl!, 0);
  return { n: c.length, stake, pnl, wret: stake > 0 ? pnl / stake : null };
}
