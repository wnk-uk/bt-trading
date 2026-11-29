import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { computeLeague, describeJudgment, describeTech, shortTech, CAPITAL, type Account, type Pick } from "../../../lib/investors.mts";
import { getUniverse } from "../../../lib/techniques.mts";
import { listSelections } from "../../../lib/real.mts";
import { krw } from "../../components/ui";
import { diffClass, pct, pp } from "../../guide/fmt";
import { selectInvestor } from "../actions";
import ContextButton from "../../components/ContextButton";

const won = (v: number) => `${krw(Math.round(v))}원`;
const th = "px-3 py-2.5 text-right font-medium";
const td = "px-3 py-2 text-right";

export default async function InvestorPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ err?: string }> }) {
  await connection();
  const { id } = await params;
  const { err } = await searchParams;
  const { rows, asOf } = computeLeague();
  const x = rows.find((r) => r.inv.id === Number(id));
  if (!x) notFound();
  const { names } = getUniverse();
  const sel = listSelections().find((s) => s.investor_id === x.inv.id && !s.ended_at);
  const techName = new Map<string, string>([...x.livePicks, x.now].flatMap((p) => p.techs.map((t) => [t.key, shortTech(t.tech)] as [string, string])));

  return (
    <div className="space-y-8">
      <div>
        <div className="text-sm text-muted-foreground"><Link href="/trading" className="hover:underline">투자자 선별</Link> / #{x.inv.id}</div>
        <h1 className="mt-1 text-[1.75rem] font-semibold tracking-tight">
          투자자 #{x.inv.id}
          {x.inv.retired && <span className="ml-3 align-middle text-sm font-normal text-muted-foreground">{x.inv.retired} 탈락</span>}
          {x.passed && <span className="ml-3 rounded bg-up-soft px-2 py-0.5 align-middle text-sm text-up">최종 후보</span>}
          <span className="ml-3 align-middle"><ContextButton id={x.inv.id} size="md" /></span>
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">{x.inv.generation}세대 · {x.inv.born} 생김{x.inv.parents ? ` · 부모 #${x.inv.parents.replace(",", ", #")}` : ""} · 기준일 {asOf}</p>
      </div>

      <section className="rounded-md border bg-card px-4 py-4 text-sm sm:px-6">
        <h2 className="font-semibold">판단 방식</h2>
        <p className="mt-1">{describeJudgment(x.inv.judgment)}</p>
        <p className="mt-1 text-xs text-muted-foreground">고를 때는 그 시점까지 끝난 거래의 성적만 봅니다. 돈 관리: 시작 {won(CAPITAL)}, 동시에 최대 {x.inv.judgment.slots}종목, 한 종목에 계좌의 1/{x.inv.judgment.slots}까지. 자세한 조건은 context 버튼.</p>
        <h3 className="mt-4 font-semibold">지금 고른 기법 <span className="font-normal text-muted-foreground">· {x.now.from} 기준</span></h3>
        <PickList pick={x.now} />
      </section>

      <section className="rounded-md border bg-card px-4 py-4 text-sm sm:px-6">
        <h2 className="font-semibold">이 투자자 선별</h2>
        {sel ? (
          <p className="mt-1 text-muted-foreground">{sel.selected_at}에 {won(sel.amount)}으로 선별했습니다. <Link href="/trading/selected" className="underline">선별 투자자 관리</Link>에서 보거나 해제할 수 있습니다.</p>
        ) : x.inv.retired ? (
          <p className="mt-1 text-muted-foreground">탈락한 투자자는 선별할 수 없습니다.</p>
        ) : (
          <form action={selectInvestor} className="mt-2 flex flex-wrap items-end gap-2">
            <input type="hidden" name="investor" value={x.inv.id} />
            <label className="text-xs text-muted-foreground">맡길 금액(원)
              <input name="amount" inputMode="numeric" defaultValue="1,000,000" className="mt-1 block w-36 rounded-sm border bg-background px-2 py-1.5 text-sm text-foreground" />
            </label>
            <label className="text-xs text-muted-foreground">메모 (선택)
              <input name="note" className="mt-1 block w-56 rounded-sm border bg-background px-2 py-1.5 text-sm text-foreground" />
            </label>
            <button className="rounded-sm bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90">선별하기</button>
            <p className="w-full text-xs text-muted-foreground">{x.passed ? "최종 후보 기준을 통과한 투자자입니다." : "아직 최종 후보 기준(실시간 28일·30건 이상 + 수익)을 통과하지 않았습니다."} 선별해도 실제 주문은 아직 나가지 않습니다.</p>
            {err && <p className="w-full text-xs text-down">{err}</p>}
          </form>
        )}
      </section>

      <AccountView title="계좌" sub={`매매 시작일 ${x.live.start}부터 · 실시간 매매 엔진이 기록한 체결`} a={x.live} picks={x.livePicks} techName={techName} names={names} empty="아직 거래가 없습니다. 매일 아침 새 일봉이 나오면 고른 기법의 신호를 확인합니다." />
    </div>
  );
}

function PickList({ pick }: { pick: Pick }) {
  if (!pick.techs.length) return <p className="mt-1 text-muted-foreground">조건에 맞는 기법이 없어 현금으로 기다립니다.</p>;
  return (
    <ol className="mt-1 space-y-2">
      {pick.techs.map((t, k) => {
        const d = describeTech(t.tech);
        return (
          <li key={t.key} className="rounded-sm border px-3 py-2">
            <div className="text-xs text-muted-foreground">{k + 1}순위 · 고를 때 성적: {Math.round(t.n).toLocaleString()}건 · 승률 {pct(t.win)} · 거래당 <span className={diffClass(t.mean)}>{pp(t.mean, 2)}</span></div>
            <div className="mt-1"><span className="text-muted-foreground">살 때</span> <Link href={`/guide/${t.tech.signal}`} className="hover:underline">{d.buy}</Link> (1시간봉 마감) → 그 순간 현재가로 매수</div>
            <div><span className="text-muted-foreground">팔 때</span> {d.sell}</div>
            <div><span className="text-muted-foreground">조건</span> {d.btc}</div>
          </li>
        );
      })}
    </ol>
  );
}

function AccountView({ title, sub, a, picks, techName, names, empty, limit }: { title: string; sub: string; a: Account; picks: Pick[]; techName: Map<string, string>; names: Map<string, string>; empty: string; limit?: number }) {
  const holding = a.trades.filter((t) => !t.exitDate);
  const shown = limit ? a.trades.slice(0, limit) : a.trades;
  // 기법을 바꾼 시점만 (같은 기법을 계속 고르면 한 줄로)
  const changes = picks.filter((p, k) => k === 0 || p.techs.map((t) => t.key).join() !== picks[k - 1].techs.map((t) => t.key).join());
  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
        <p className="text-sm text-muted-foreground">{sub}</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-4">
        <Stat label="평가액" value={won(a.equity)} sub={<span className={diffClass(a.ret)}>{pp(a.ret)}</span>} />
        <Stat label="현금" value={won(a.cash)} sub={`보유 ${holding.length}종목`} />
        <Stat label="끝난 거래" value={`${a.closed.n.toLocaleString()}건`} sub={a.closed.n ? `승률 ${pct(a.closed.win)} · 거래당 ${pp(a.closed.mean, 2)}` : "—"} />
        <Stat label="최대 하락" value={pp(a.mdd)} sub="가장 높았던 평가액 대비" />
      </div>
      {a.curve.length > 1 && <Curve a={a} />}
      {changes.length > 0 && (
        <details className="rounded-md border bg-card px-4 py-2 text-sm">
          <summary className="cursor-pointer font-medium">고른 기법이 바뀐 기록 {changes.length}번</summary>
          <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
            {[...changes].reverse().slice(0, 30).map((p) => (
              <li key={p.from}><span className="tabular text-foreground">{p.from}</span> → {p.techs.length ? p.techs.map((t) => techName.get(t.key)).join(" / ") : "현금"}</li>
            ))}
          </ul>
        </details>
      )}
      {a.trades.length === 0 ? <p className="text-sm text-muted-foreground">{empty}</p> : (
        <div className="overflow-x-auto rounded-md border bg-card">
          <table className="tabular w-full text-sm">
            <thead className="border-b border-border text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2.5 text-left font-medium">종목 · 쓴 기법</th>
                <th className="px-3 py-2.5 text-left font-medium">산 날 → 판 날</th>
                <th className={th}>넣은 돈 → 받은 돈</th>
                <th className={th}>수익률</th>
                <th className="hidden px-3 py-2.5 text-left font-medium md:table-cell">판 이유</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((t) => (
                <tr key={`${t.market}-${t.entryDate}`} className="border-b border-border/60 last:border-0">
                  <td className="px-3 py-2">{names.get(t.market) ?? t.market} <span className="text-xs text-muted-foreground">{t.market.replace("KRW-", "")}</span><div className="text-xs text-muted-foreground">{techName.get(t.tech) ?? t.tech}</div></td>
                  <td className="px-3 py-2">{t.entryDate} → {t.exitDate ?? <span className="text-info">보유 중</span>}<div className="text-xs text-muted-foreground">신호 {t.signalDate} · 매수가 {krw(t.entryPrice)}원</div></td>
                  <td className={td}>{won(t.stake)} → {won(t.value)}</td>
                  <td className={`${td} font-semibold ${diffClass(t.ret)}`}>{pp(t.ret)}</td>
                  <td className="hidden px-3 py-2 text-xs text-muted-foreground md:table-cell">{t.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {limit && a.trades.length > limit && <p className="text-xs text-muted-foreground">최근 {limit}건만 표시 (전체 {a.trades.length.toLocaleString()}건).</p>}
    </section>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub: React.ReactNode }) {
  return (
    <div className="rounded-md border bg-card px-4 py-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-lg font-semibold">{value}</div>
      <div className="text-xs text-muted-foreground">{sub}</div>
    </div>
  );
}

/** 평가액 흐름 (시작 금액 = 점선). */
function Curve({ a }: { a: Account }) {
  const W = 800, H = 160, pts = a.curve;
  const vs = pts.map((p) => p.v);
  const lo = Math.min(CAPITAL, ...vs), hi = Math.max(CAPITAL, ...vs);
  const y = (v: number) => H - 8 - ((v - lo) / (hi - lo || 1)) * (H - 16);
  const x = (k: number) => (k / (pts.length - 1)) * W;
  const path = pts.map((p, k) => `${k ? "L" : "M"}${x(k).toFixed(1)},${y(p.v).toFixed(1)}`).join("");
  return (
    <figure className="rounded-md border bg-card px-3 py-2">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-40 w-full" preserveAspectRatio="none" role="img" aria-label={`평가액 흐름: ${won(pts[0].v)}에서 ${won(pts[pts.length - 1].v)}`}>
        <line x1="0" x2={W} y1={y(CAPITAL)} y2={y(CAPITAL)} stroke="var(--muted-foreground)" strokeDasharray="4 4" strokeWidth="1" vectorEffect="non-scaling-stroke" />
        <path d={path} fill="none" stroke={a.ret >= 0 ? "var(--up)" : "var(--down)"} strokeWidth="2" vectorEffect="non-scaling-stroke" />
      </svg>
      <figcaption className="flex justify-between text-xs text-muted-foreground"><span>{pts[0].date}</span><span>점선 = 시작 {won(CAPITAL)} · 최고 {won(hi)} · 최저 {won(lo)}</span><span>{pts[pts.length - 1].date}</span></figcaption>
    </figure>
  );
}
