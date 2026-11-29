import { openDb } from './db.mts';
import { ensureLive, kstStartKey, type LiveTrade } from './live.mts';
import { getLeagueStart, loadTechniqueStats, shortTech, signalGroup, exitKindLabel, type Tech, type InvestorExit } from './investors.mts';
import { COST } from './strategy.mts';

// 통계(2026-11-30 현행화): 매매 시작일 이후 실시간 매매 엔진이 남긴 모든 투자자의 가상 체결(league_trades).
//   보유 중인 거래는 마지막 현재가(live_prices)로 지금 판다고 가정(비용 차감)해 평가하고, 승률·거래당은 끝난 거래만 센다.

export type StatTrade = {
  id: number; investor: number; market: string; techKey: string; tech: Tech | null; techName: string;
  signal: string; group: string; exitKind: InvestorExit['kind'] | '?';
  entryAt: string; exitAt: string | null; stake: number; value: number; pnl: number; ret: number; open: boolean;
  reason: string; catalogMean: number | null; // 그 기법의 과거 성적(거래당) — 실시간과 비교
};

export function loadLeagueTrades(): { trades: StatTrade[]; start: string | null; priceAt: string | null } {
  const db = openDb();
  let rows: LiveTrade[], px: Map<string, number>, start: string | null, priceAt: string | null;
  try {
    ensureLive(db);
    start = getLeagueStart(db);
    const from = start ? kstStartKey(start) : '';
    rows = db.prepare('SELECT * FROM league_trades WHERE entry_bar >= ? ORDER BY entry_at DESC, id DESC').all(from) as LiveTrade[];
    const pr = db.prepare('SELECT market, price, at FROM live_prices').all() as { market: string; price: number; at: string }[];
    px = new Map(pr.map((r) => [r.market, r.price]));
    priceAt = pr.reduce<string | null>((a, r) => (!a || r.at > a ? r.at : a), null);
  } finally {
    db.close();
  }
  const stats = new Map(loadTechniqueStats().map((s) => [s.key, s]));
  const trades = rows.map((t): StatTrade => {
    const st = stats.get(t.tech), exit = JSON.parse(t.exit) as InvestorExit;
    const value = t.value ?? t.qty * (px.get(t.market) ?? t.base_price) * (1 - t.slip) * (1 - COST.fee);
    const signal = t.tech.split('|')[0];
    return {
      id: t.id, investor: t.investor_id, market: t.market, techKey: t.tech, tech: st?.tech ?? null, techName: st ? shortTech(st.tech) : t.tech,
      signal, group: signalGroup(signal), exitKind: exit.kind ?? '?',
      entryAt: t.entry_at, exitAt: t.exit_at, stake: t.stake, value, pnl: value - t.stake, ret: value / t.stake - 1, open: t.exit_at == null,
      reason: t.reason ?? '보유 중', catalogMean: st?.mean ?? null,
    };
  });
  return { trades, start, priceAt };
}

export type Group = { key: string; label: string; n: number; closed: number; win: number | null; mean: number | null; pnl: number; catalogMean: number | null };

/** 거래들을 key로 묶어 건수·승률(끝난 거래)·거래당(끝난 거래)·손익(평가 포함). */
export function groupBy(trades: StatTrade[], key: (t: StatTrade) => string, label: (k: string, t: StatTrade) => string = (k) => k): Group[] {
  const m = new Map<string, StatTrade[]>();
  for (const t of trades) { const k = key(t); (m.get(k) ?? m.set(k, []).get(k)!).push(t); }
  return [...m].map(([k, list]) => {
    const c = list.filter((t) => !t.open);
    const cm = list.map((t) => t.catalogMean).filter((x): x is number => x != null);
    return {
      key: k, label: label(k, list[0]), n: list.length, closed: c.length,
      win: c.length ? c.filter((t) => t.ret > 0).length / c.length : null,
      mean: c.length ? c.reduce((a, t) => a + t.ret, 0) / c.length : null,
      pnl: list.reduce((a, t) => a + t.pnl, 0),
      catalogMean: cm.length ? cm.reduce((a, b) => a + b, 0) / cm.length : null,
    };
  }).sort((a, b) => b.n - a.n);
}

export const kstHour = (iso: string) => new Date(Date.parse(iso) + 9 * 3_600_000).getUTCHours();
export const kstDate = (iso: string) => new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(0, 10);
export const exitLabel = (k: StatTrade['exitKind']) => (k === '?' ? '알 수 없음' : exitKindLabel[k]);
