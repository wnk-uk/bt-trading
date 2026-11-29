import Link from "next/link";
import { connection } from "next/server";
import { loadLeagueTrades, groupBy, kstDate, kstHour, exitLabel, type Group } from "../../lib/leaguestats.mts";
import { computeLeague } from "../../lib/investors.mts";
import { SIGNALS } from "../../lib/signals.mts";
import { krw } from "../components/ui";
import Term from "../components/Term";
import { diffClass, pct, pp } from "../guide/fmt";

// 통계 (2026-11-30 현행화): 매매 시작일 이후 투자자 리그의 실시간 가상 체결만. 예전 일봉 기법 통계는 내림.
const th = "px-3 py-2.5 text-right font-medium";
const td = "px-3 py-2 text-right";
const won = (v: number) => `${v < 0 ? "−" : ""}${krw(Math.round(Math.abs(v)))}원`;
const signalName = (k: string) => SIGNALS.find((s) => s.key === k)?.name ?? k;
const reasonGroup = (r: string) => (r.includes("익절") ? "목표 이익 (익절)" : r.includes("손절") ? "손절" : r.includes("보유 끝") ? "보유 시간 끝" : r.includes("20시간선") ? "20시간선 이탈" : r.includes("정리") ? "최대 보유 시간 정리" : "보유 중");

export default async function StatsPage() {
  await connection();
  const { trades, start, priceAt } = loadLeagueTrades();
  const { rows } = computeLeague();
  const active = rows.filter((r) => !r.inv.retired);
  const closed = trades.filter((t) => !t.open);
  const traded = active.filter((r) => r.live.trades.length > 0);
  const plus = traded.filter((r) => r.live.ret > 0).length;
  const win = closed.length ? closed.filter((t) => t.ret > 0).length / closed.length : null;
  const mean = closed.length ? closed.reduce((a, t) => a + t.ret, 0) / closed.length : null;
  const pnl = trades.reduce((a, t) => a + t.pnl, 0);
  const avgInv = active.length ? active.reduce((a, r) => a + r.live.ret, 0) / active.length : null;

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-[1.75rem] font-semibold tracking-tight">통계</h1>
        <p className="mt-1 max-w-[75ch] text-sm text-muted-foreground">
          매매 시작일({start ?? "—"}) 이후 가상 투자자 {active.length}명이 실시간 매매 엔진으로 실제 업비트 시세에 체결한 거래 전체입니다(가상 체결, 실제 돈 아님).
          <Term k="winrate">승률</Term>·<Term k="expectancy">거래당</Term>은 끝난 거래만, 손익은 보유 중인 거래를 현재가로 평가해 포함합니다{priceAt ? ` (현재가 ${priceAt.replace("T", " ").slice(0, 16)} UTC)` : ""}. 하나하나는 <Link href="/stats/records" className="underline">체결 기록</Link>에서.
        </p>
      </div>

      <section className="grid gap-3 sm:grid-cols-4">
        <Card label="매수 체결" value={`${trades.length.toLocaleString()}건`} sub={`보유 중 ${(trades.length - closed.length).toLocaleString()}건`} />
        <Card label="끝난 거래 승률" value={pct(win)} sub={`${closed.length.toLocaleString()}건 · 거래당 ${pp(mean, 2)}`} cls={diffClass(mean)} />
        <Card label="손익 합계" value={won(pnl)} sub="모든 투자자 · 평가 포함" cls={diffClass(pnl)} />
        <Card label="투자자" value={`플러스 ${plus} / 거래한 ${traded.length}명`} sub={`전체 평균 수익률 ${pp(avgInv, 2)}`} />
      </section>

      {trades.length === 0 ? (
        <p className="rounded-md border bg-card px-4 py-8 text-center text-sm text-muted-foreground">아직 체결이 없습니다. 매시 정각 1시간봉이 끝나면 엔진이 매매합니다.</p>
      ) : (
        <>
          <GroupTable title="날짜별 (KST)" groups={groupBy(trades, (t) => kstDate(t.entryAt)).sort((a, b) => b.key.localeCompare(a.key))} />
          <div className="grid gap-6 lg:grid-cols-2">
            <GroupTable title="판 이유별" groups={groupBy(trades, (t) => reasonGroup(t.reason))} hideCatalog />
            <GroupTable title="매도 방식별" groups={groupBy(trades, (t) => t.exitKind, (k) => exitLabel(k as Parameters<typeof exitLabel>[0]))} />
          </div>
          <GroupTable title="매수 신호별" desc="과거 거래당 = 그 기법들의 과거 1년 성적(자금 제한 없이). 실시간이 크게 낮으면 실제 체결이 과거 가정보다 불리하다는 뜻." groups={groupBy(trades, (t) => t.signal, (k) => signalName(k))} />
          <GroupTable title="매수 시각별 (KST 몇 시 봉 마감에 샀나)" groups={groupBy(trades, (t) => String(kstHour(t.entryAt)).padStart(2, "0"), (k) => `${k}시`).sort((a, b) => a.key.localeCompare(b.key))} hideCatalog />
        </>
      )}
    </div>
  );
}

function GroupTable({ title, desc, groups, hideCatalog }: { title: string; desc?: string; groups: Group[]; hideCatalog?: boolean }) {
  return (
    <section className="space-y-2">
      <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
      {desc && <p className="text-xs text-muted-foreground">{desc}</p>}
      <div className="overflow-x-auto rounded-md border bg-card">
        <table className="tabular w-full text-sm">
          <thead className="border-b border-border text-xs text-muted-foreground">
            <tr>
              <th className="px-3 py-2.5 text-left font-medium">구분</th>
              <th className={th}>매수</th>
              <th className={th}>끝난 거래 승률</th>
              <th className={th}>거래당<div className="font-normal">끝난 거래</div></th>
              {!hideCatalog && <th className={`${th} hidden md:table-cell`}>과거 거래당<div className="font-normal">기법 1년</div></th>}
              <th className={th}>손익<div className="font-normal">평가 포함</div></th>
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <tr key={g.key} className="border-b border-border/60 last:border-0">
                <td className="px-3 py-2">{g.label}</td>
                <td className={td}>{g.n.toLocaleString()}</td>
                <td className={td}>{pct(g.win)}<div className="text-xs text-muted-foreground">{g.closed}건</div></td>
                <td className={`${td} ${diffClass(g.mean)}`}>{pp(g.mean, 2)}</td>
                {!hideCatalog && <td className={`${td} hidden md:table-cell ${diffClass(g.catalogMean)}`}>{pp(g.catalogMean, 2)}</td>}
                <td className={`${td} ${diffClass(g.pnl)}`}>{won(g.pnl)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Card({ label, value, sub, cls = "" }: { label: string; value: string; sub: string; cls?: string }) {
  return (
    <div className="rounded-md border bg-card px-4 py-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`mt-1 text-lg font-semibold ${cls}`}>{value}</div>
      <div className="text-xs text-muted-foreground">{sub}</div>
    </div>
  );
}
