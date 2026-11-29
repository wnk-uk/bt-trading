import type { DatabaseSync } from 'node:sqlite';
import { openDb } from './db.mts';
import { choose, loadInvestors, loadTechniqueStats, prefixer, shortTech, windowLabel, getLeagueStart, liveStartOf, exitKindLabel, type Investor, type Judgment } from './investors.mts';
import { loadLiveAccounts } from './live.mts';

// 원형 탁자 (2026-11-30 사용자: 매일 각 투자자가 포트폴리오·현재 상황을 모두에게 공유하고, 서로 피드백).
//   피드백은 규칙으로 만든다(무료). 피드백은 기록만 하고 투자자의 판단에는 반영하지 않는다 (각자 다른 판단 유지).
//   투자자 A의 피드백 대상: ① 오늘 수익 1위 ② 수익 순위 바로 위 투자자. A는 자기 판단 기준으로 상대가 고른 기법을 평가한다.

export type Report = {
  equity: number; ret: number; cash: number;
  holdings: { market: string; ret: number; tech: string }[];
  bought: string[]; sold: { market: string; ret: number; reason: string }[];
  picks: string[]; // 기법 이름
};

function ensure(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS league_reports (date TEXT NOT NULL, investor_id INTEGER NOT NULL, report TEXT NOT NULL, PRIMARY KEY (date, investor_id));
    CREATE TABLE IF NOT EXISTS league_feedback (date TEXT NOT NULL, from_id INTEGER NOT NULL, to_id INTEGER NOT NULL, text TEXT NOT NULL, PRIMARY KEY (date, from_id, to_id));
  `);
}

const pct = (x: number, d = 1) => `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(d)}%`;
const cond = (j: Judgment) => [`${windowLabel(j.window)} ${j.metric === 'mean' ? '거래당 수익' : j.metric === 'win' ? '승률' : '수익 플러스 중 승률'}`, `거래 ${j.minTrades}건 이상`, j.exit !== 'any' ? `${exitKindLabel[j.exit]}만` : null, j.btc === 'bull' ? 'BTC 조건 있는 것만' : null].filter(Boolean).join(', ');

/** 오늘(KST 날짜) 보고서와 피드백을 만든다. 반환: 요약 문장. */
export function writeRoundTable(path?: string): string {
  const today = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
  const db = openDb(path);
  let invs: Investor[], leagueStart: string | null;
  try { ensure(db); invs = loadInvestors(db).filter((x) => !x.retired && 'metric' in x.judgment); leagueStart = getLeagueStart(db); } finally { db.close(); }
  const stats = loadTechniqueStats();
  const perf = prefixer(stats);
  const name = new Map(stats.map((s) => [s.key, shortTech(s.tech)]));
  const { accounts, picks } = loadLiveAccounts((id) => liveStartOf(invs.find((x) => x.id === id)?.born ?? today, leagueStart));
  const acct = (id: number) => accounts.get(id);
  const pickOf = (id: number) => picks.get(id)?.at(-1)?.keys ?? [];
  const utcToday = new Date().toISOString().slice(0, 10);

  const reports = new Map<number, Report>();
  for (const inv of invs) {
    const a = acct(inv.id);
    const trades = a?.trades ?? [];
    reports.set(inv.id, {
      equity: a?.equity ?? 1_000_000, ret: a?.ret ?? 0, cash: a?.cash ?? 1_000_000,
      holdings: trades.filter((t) => !t.exitDate).map((t) => ({ market: t.market, ret: t.ret, tech: name.get(t.tech) ?? t.tech })),
      bought: trades.filter((t) => t.entryDate.startsWith(utcToday)).map((t) => t.market),
      sold: trades.filter((t) => t.exitDate?.startsWith(utcToday)).map((t) => ({ market: t.market, ret: t.ret, reason: t.reason })),
      picks: pickOf(inv.id).map((k) => name.get(k) ?? k),
    });
  }

  const ranked = [...invs].sort((p, q) => (reports.get(q.id)!.ret - reports.get(p.id)!.ret) || p.id - q.id);
  const leader = ranked[0];
  const fb: { from: number; to: number; text: string }[] = [];
  const evalFor = (a: Investor) => {
    const all = choose({ ...a.judgment, topK: 100_000 as Judgment['topK'] }, stats, perf, utcToday);
    return { all, rank: new Map(all.map((c, k) => [stats[c.k].key, { r: k + 1, ...c }])) };
  };
  ranked.forEach((a, k) => {
    const targets = [leader, ranked[k - 1]].filter((t, i, arr): t is Investor => !!t && t.id !== a.id && arr.findIndex((x) => x?.id === t.id) === i);
    if (!targets.length) return;
    const mine = evalFor(a), ra = reports.get(a.id)!;
    const myTop = mine.all[0] ? name.get(stats[mine.all[0].k].key) : null;
    for (const b of targets) {
      const rb = reports.get(b.id)!;
      const theirs = pickOf(b.id)[0];
      const parts: string[] = [];
      if (theirs) {
        const e = mine.rank.get(theirs);
        parts.push(e
          ? `내 기준(${cond(a.judgment)})으로 보면 네가 고른 '${name.get(theirs)}'은 ${e.r.toLocaleString()}위야 (승률 ${(e.win * 100).toFixed(1)}%, 거래당 ${pct(e.mean, 2)}).`
          : `네가 고른 '${name.get(theirs)}'은 내 기준(${cond(a.judgment)})으로는 후보에도 못 들어 (조건 밖이거나 성적 미달).`);
        if (myTop && myTop !== name.get(theirs)) parts.push(`나는 '${myTop}'을 1순위로 봐.`);
      } else parts.push('너는 지금 고른 기법 없이 현금으로 기다리고 있네.');
      parts.push(`계좌는 너 ${pct(rb.ret)}, 나 ${pct(ra.ret)}${rb.ret > ra.ret + 1e-9 ? ' — 지금은 네 판단이 앞서 있어.' : rb.ret < ra.ret - 1e-9 ? ' — 아직은 내 쪽이 앞서.' : '로 같아.'}`);
      const both = ra.holdings.map((h) => h.market).filter((m) => rb.holdings.some((h) => h.market === m));
      if (both.length) parts.push(`우리 둘 다 ${both.map((m) => m.replace('KRW-', '')).join(', ')}을 들고 있어.`);
      fb.push({ from: a.id, to: b.id, text: parts.join(' ') });
    }
  });

  const w = openDb(path);
  try {
    ensure(w);
    w.exec('BEGIN');
    w.prepare('DELETE FROM league_reports WHERE date = ?').run(today);
    w.prepare('DELETE FROM league_feedback WHERE date = ?').run(today);
    const ir = w.prepare('INSERT INTO league_reports VALUES (?, ?, ?)'), ifb = w.prepare('INSERT OR REPLACE INTO league_feedback VALUES (?, ?, ?, ?)');
    for (const [id, r] of reports) ir.run(today, id, JSON.stringify(r));
    for (const f of fb) ifb.run(today, f.from, f.to, f.text);
    w.exec('COMMIT');
  } finally {
    w.close();
  }
  return `${today} · 보고 ${reports.size}명 · 피드백 ${fb.length}건`;
}

export function loadRoundTable(date?: string): { dates: string[]; date: string | null; reports: Map<number, Report>; feedback: { from_id: number; to_id: number; text: string }[] } {
  const db = openDb();
  try {
    ensure(db);
    const dates = (db.prepare('SELECT DISTINCT date FROM league_reports ORDER BY date DESC LIMIT 60').all() as { date: string }[]).map((r) => r.date);
    const d = date && dates.includes(date) ? date : dates[0] ?? null;
    if (!d) return { dates, date: null, reports: new Map(), feedback: [] };
    const reports = new Map((db.prepare('SELECT investor_id, report FROM league_reports WHERE date = ?').all(d) as { investor_id: number; report: string }[]).map((r) => [r.investor_id, JSON.parse(r.report) as Report]));
    const feedback = db.prepare('SELECT from_id, to_id, text FROM league_feedback WHERE date = ?').all(d) as { from_id: number; to_id: number; text: string }[];
    return { dates, date: d, reports, feedback };
  } finally {
    db.close();
  }
}
