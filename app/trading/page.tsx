import Link from "next/link";
import { connection } from "next/server";
import {
  computeLeague, describeJudgment, shortTech, loadDailyRanks, nextSelection, readLeagueStart, liveStartOf, windowLabel,
  CAPITAL, CATALOG, GEN_DAYS, PASS_DAYS, PASS_TRADES, SELECT_MIN_TRADES, WIN_RANK_MIN, J_COMBOS,
  type Account, type LeagueRow, type Judgment,
} from "../../lib/investors.mts";
import { Chip, krw } from "../components/ui";
import { getUniverse } from "../../lib/techniques.mts";
import Term from "../components/Term";
import ContextButton from "../components/ContextButton";
import { diffClass, pct, pp } from "../guide/fmt";

// 투자자 선별: 투자자마다 판단 방식이 다르고, 그 판단으로 매매 기법 목록에서 기법을 골라 100만 원으로 매매한다.
const th = "px-3 py-2.5 text-right font-medium";
const td = "px-3 py-2 text-right";
const thMinor = `${th} hidden lg:table-cell`, tdMinor = `${td} hidden lg:table-cell`;
const won = (v: number) => `${krw(Math.round(v))}원`;
/** UTC 봉 키('2026-11-29T15:00Z') → 'KST 11-30 00시'. 일봉 날짜는 그대로. */
const kstLabel = (k: string) => (k.includes('T') ? `KST ${new Date(Date.parse(k) + 9 * 3_600_000).toISOString().slice(5, 13).replace('T', ' ')}시` : k);
const METRIC_SHORT: Record<Judgment["metric"], string> = { win: "승률", mean: "거래당 수익", safe: "수익 플러스 중 승률" };

const VIEWS = {
  ret: "수익 순위",
  win: "승률 순위",
} as const;
type View = keyof typeof VIEWS;

function pool(list: Account[]) {
  const n = list.reduce((s, a) => s + a.closed.n, 0);
  return { ret: list.length ? list.reduce((s, a) => s + a.ret, 0) / list.length : null, win: n ? list.reduce((s, a) => s + a.closed.win * a.closed.n, 0) / n : null, n };
}

export default async function TradingPage({ searchParams }: { searchParams: Promise<{ v?: string }> }) {
  await connection();
  const sp = await searchParams;
  const { rows, asOf } = computeLeague();
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">아직 가상 투자자가 없습니다. <code>npm run league</code>를 한 번 실행하면 1세대가 만들어집니다.</p>;

  const active = rows.filter((x) => !x.inv.retired);
  const generation = Math.max(...rows.map((x) => x.inv.generation));
  const genBorn = active.find((x) => x.inv.generation === generation)?.inv.born ?? asOf;
  const leagueStart = readLeagueStart();
  const startDay = liveStartOf(genBorn, leagueStart);
  const daily = loadDailyRanks();
  const { names } = getUniverse();
  const liveClosed = active.reduce((s, x) => s + x.live.closed.n, 0);
  const passed = active.filter((x) => x.passed);
  const view: View = sp.v && sp.v in VIEWS ? (sp.v as View) : "ret";

  // 순위는 지금 계좌로 바로 계산 (매일 기록한 순위는 ▲▼ 비교용). 거래가 있는 투자자를 같은 수익률의 거래 없는 투자자보다 앞에.
  const list: { x: LeagueRow; rank: number | null; prev: number | null }[] = (() => {
    const key = view === "ret" ? "rank_ret" : "rank_win";
    const ok = (x: LeagueRow) => view === "ret" || x.live.closed.n >= WIN_RANK_MIN;
    const score = (x: LeagueRow) => (view === "ret" ? x.live.ret : x.live.closed.win);
    const sorted = [...active].sort((a, b) => Number(ok(b)) - Number(ok(a)) || score(b) - score(a) || b.live.trades.length - a.live.trades.length || a.inv.id - b.inv.id);
    let r = 0;
    return sorted.map((x) => ({ x, rank: ok(x) ? ++r : null, prev: daily.today.get(x.inv.id)?.[key] ?? null }));
  })();

  const traits: { title: string; groups: { label: string; rows: LeagueRow[] }[] }[] = [
    { title: "무엇을 보고 고르나", groups: (["win", "mean", "safe"] as Judgment["metric"][]).map((m) => ({ label: METRIC_SHORT[m], rows: active.filter((x) => x.inv.judgment.metric === m) })) },
    { title: "성적을 보는 기간", groups: ([0, 730, 365, 182] as Judgment["window"][]).map((w) => ({ label: windowLabel(w), rows: active.filter((x) => x.inv.judgment.window === w) })) },
    { title: "동시에 쓰는 기법 수", groups: ([1, 3] as const).map((k) => ({ label: `${k}개`, rows: active.filter((x) => x.inv.judgment.topK === k) })) },
  ];

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-[1.75rem] font-semibold tracking-tight">투자자 선별 <span className="text-lg font-normal text-muted-foreground">· 가상 투자자 {active.length}명</span></h1>
        <p className="mt-2 max-w-[78ch] text-sm text-muted-foreground">
          투자자에게 정해진 매매 규칙은 없습니다. 각자 <b className="text-foreground">자기만의 판단 방식</b>으로 <Link href="/trading/techniques" className="underline">매매 기법 {CATALOG.length.toLocaleString()}개</Link>의 성적을 보고 좋아 보이는 기법을 골라 <b className="text-foreground">{won(CAPITAL)}</b>으로 투자하고, 주기마다 다시 고릅니다.
          마음에 드는 투자자를 눌러 선별하면 나중에 실제 돈으로 따라 합니다(<Link href="/trading/selected" className="underline">선별 투자자 관리</Link>). 데이터 기준 {kstLabel(asOf)} 봉까지.
        </p>
      </div>

      <section className="grid gap-3 sm:grid-cols-4">
        <Card label="매매 시작일" value={startDay} sub={<>{generation}세대 · <Link href="/trading/config" className="underline">설정에서 변경</Link></>} />
        <Card label="다음 선발" value={nextSelection(genBorn, leagueStart)} sub={`${GEN_DAYS}일마다 하위 절반 교체`} />
        <Card label="실시간 끝난 거래" value={`${liveClosed.toLocaleString()}건`} sub={`순위 기록 ${daily.date ? kstLabel(daily.date) : "아직 없음"}`} />
        <Card label="최종 후보" value={`${passed.length}명`} sub={`실시간 ${PASS_DAYS}일·${PASS_TRADES}건 이상 + 수익`} />
      </section>

      <section className="rounded-md border bg-card px-4 py-4 text-sm sm:px-6">
        <h2 className="font-semibold">어떻게 움직이나</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
          <li><b className="text-foreground">판단:</b> 투자자마다 판단 조건 17가지(조합 {J_COMBOS.toLocaleString()}가지)가 다릅니다 — 기법을 고를 때 어떤 성적을 어느 기간으로 보고 최근 흐름·자기 실패를 따지는지, 살 때 어떤 종목·시간대·BTC 흐름을 피하고 몇 종목까지 들고 계좌가 빠지면 쉬는지. 고를 때는 <b className="text-foreground">그 시점까지 끝난 거래의 성적만</b> 봅니다.</li>
          <li><b className="text-foreground">매매(실시간):</b> <b className="text-foreground">매시 정각 1시간봉이 끝날 때마다</b> 고른 기법의 신호가 뜬 종목을 그 순간 업비트 현재가로 사고, 익절·손절은 체결가가 닿는 즉시(초 단위) 팝니다. 보유 시간·20시간선 기준 매도는 해당 1시간봉 마감 때 현재가로. 동시 보유 종목 수(3·5·10)와 종목·시간대·BTC 흐름 조건은 투자자 판단에 따라 다릅니다. <Term k="fee">수수료</Term>·<Term k="slippage">슬리피지</Term> 포함.</li>
          <li><b className="text-foreground">순위:</b> 매일 오전 9시에 실시간 계좌로 수익 순위·승률 순위(끝난 거래 {WIN_RANK_MIN}건 이상)를 기록합니다.</li>
          <li><b className="text-foreground">선발:</b> {GEN_DAYS}일마다 실시간 거래 {SELECT_MIN_TRADES}건 이상인 투자자를 수익률로 줄 세워 하위 절반을 탈락시키고, 상위 절반의 판단 방식을 섞고 조금 바꿔 새 투자자를 만듭니다.</li>
        </ul>
      </section>

      <section className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="mr-2 text-lg font-semibold tracking-tight">투자자 순위</h2>
          {(Object.keys(VIEWS) as View[]).map((k) => <Chip key={k} size="sm" href={`/trading?v=${k}`} on={k === view}>{VIEWS[k]}</Chip>)}
          <span className="text-xs text-muted-foreground">지금 계좌 기준{daily.date ? ` · ▲▼ = 순위 기록(${kstLabel(daily.date)}) 대비` : ""}{view === "win" ? ` · 승률 순위는 끝난 거래 ${WIN_RANK_MIN}건 이상만` : ""}</span>
        </div>
        <div className="overflow-x-auto rounded-md border bg-card">
          <table className="tabular w-full text-sm">
            <thead className="border-b border-border text-xs text-muted-foreground">
              <tr>
                <th className="w-14 px-3 py-2.5 text-left font-medium">순위</th>
                <th className="px-3 py-2.5 text-left font-medium">투자자 · 판단 방식 · 지금 고른 기법</th>
                <th className={th}>실시간 계좌<div className="font-normal">평가액 · 수익률</div></th>
                <th className={th}>실시간 승률<div className="font-normal">끝난 거래</div></th>
                <th className={thMinor}>최대 하락<div className="font-normal">고점 대비</div></th>
              </tr>
            </thead>
            <tbody>
              {list.map(({ x, rank, prev }) => (
                <tr key={x.inv.id} className="border-b border-border/60 align-top last:border-0 hover:bg-muted/40">
                  <td className="px-3 py-2 font-semibold">
                    {rank ?? "—"}
                    {rank != null && prev != null && prev !== rank && <div className={`text-xs font-normal ${prev > rank ? "text-up" : "text-down"}`}>{prev > rank ? `▲${prev - rank}` : `▼${rank - prev}`}</div>}
                  </td>
                  <td className="max-w-[52ch] px-3 py-2">
                    <Link href={`/trading/${x.inv.id}`} className="font-medium hover:underline">투자자 #{x.inv.id}</Link>
                    <span className="ml-2 text-xs text-muted-foreground">{x.inv.generation}세대</span>
                    {x.passed && <span className="ml-2 rounded bg-up-soft px-1.5 py-0.5 text-xs text-up">최종 후보</span>}
                    <span className="ml-2"><ContextButton id={x.inv.id} /></span>
                    <div className="mt-1 text-xs text-muted-foreground">{describeJudgment(x.inv.judgment)}</div>
                    <div className="mt-1 text-xs"><span className="text-muted-foreground">지금 고른 기법</span> {x.now.techs.length ? x.now.techs.map((t) => shortTech(t.tech)).join(" / ") : <span className="text-muted-foreground">조건에 맞는 기법 없음 (현금 보유)</span>}</div>
                    {x.live.trades.some((t) => !t.exitDate) && <div className="mt-1 text-xs"><span className="text-muted-foreground">보유</span> {x.live.trades.filter((t) => !t.exitDate).map((t) => <span key={t.market} className="mr-2 whitespace-nowrap">{names.get(t.market) ?? t.market.replace("KRW-", "")} <span className={diffClass(t.ret)}>{pp(t.ret)}</span></span>)}</div>}
                  </td>
                  <td className={td}>
                    <b className="font-semibold">{won(x.live.equity)}</b> <span className={diffClass(x.live.ret)}>{pp(x.live.ret)}</span>
                    <div className="text-xs text-muted-foreground">{x.liveDays}일째 · 보유 {x.live.trades.filter((t) => !t.exitDate).length}</div>
                  </td>
                  <td className={td}>{x.live.closed.n ? pct(x.live.closed.win) : "—"}<div className="text-xs text-muted-foreground">{x.live.closed.n}건</div></td>
                  <td className={`${tdMinor} ${diffClass(x.live.mdd)}`}>{pp(x.live.mdd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-muted-foreground">모든 성적은 매매 시작일({startDay})부터 실시간 매매 엔진이 기록한 체결로 계산합니다. 기법의 과거 성적은 투자자가 기법을 고르는 판단 자료로만 씁니다(<Link href="/trading/techniques" className="underline">매매 기법 목록</Link>).</p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold tracking-tight">판단 방식별 비교 <span className="text-sm font-normal text-muted-foreground">· 같은 판단을 가진 투자자들의 매매 시작일 이후 평균</span></h2>
        <div className="grid gap-4 lg:grid-cols-3">
          {traits.map((t) => (
            <div key={t.title} className="overflow-x-auto rounded-md border bg-card">
              <table className="tabular w-full text-sm">
                <thead className="border-b border-border text-xs text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2.5 text-left font-medium">{t.title}</th>
                    <th className={th}>평균 수익률</th>
                    <th className={th}>승률<div className="font-normal">끝난 거래 합산</div></th>
                  </tr>
                </thead>
                <tbody>
                  {t.groups.map((g) => {
                    const live = pool(g.rows.map((x) => x.live));
                    return (
                      <tr key={g.label} className="border-b border-border/60 last:border-0">
                        <td className="px-3 py-2">{g.label}<div className="text-xs text-muted-foreground">{g.rows.length}명</div></td>
                        <td className={`${td} ${diffClass(live.ret)}`}>{pp(live.ret)}</td>
                        <td className={td}>{live.n ? pct(live.win) : <span className="text-muted-foreground">—</span>}<div className="text-xs text-muted-foreground">{live.n}건</div></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

function Card({ label, value, sub }: { label: string; value: string; sub: React.ReactNode }) {
  return (
    <div className="rounded-md border bg-card px-4 py-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-lg font-semibold">{value}</div>
      <div className="text-xs text-muted-foreground">{sub}</div>
    </div>
  );
}
