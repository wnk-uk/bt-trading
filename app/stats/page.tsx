import Link from "next/link";
import Term from "../components/Term";
import { connection } from "next/server";
import { asTrades, getHistory } from "../../lib/history.mts";
import { getPaperState, PAPER_MIN_DAYS, PAPER_MIN_TRADES, type PaperVariant } from "../../lib/paper.mts";
import { PAPER_TECHNIQUE, SPLIT, STATUS_LABEL, TECHNIQUES } from "../../lib/techniques.mts";
import { summarize } from "../../lib/strategy.mts";
import { getSignalStudy, hStats, HORIZONS, SIGNAL_GROUPS, SIGNAL_SPLIT, SIGNALS, touchStats, TOUCH, TOUCH_DAYS } from "../../lib/signals.mts";
import { BaseLine, HalfLine, STATUS_STYLE, WinScale, winAxis } from "../components/ui";
import { diffClass, pct, pp, ptp } from "../guide/fmt";

// 통계: 한 줄에 하나씩 핵심 수치만. 자세한 기간·연도별 수치는 기법 → 매매 히스토리, 신호 → 차트 가이드에서.
const H10 = HORIZONS.indexOf(10);
const th = "px-3 py-2.5 text-right font-medium";
const td = "px-3 py-2 text-right";
// 좁은 화면에서 숨기는 보조 열 (헤더·기준선 행·데이터 행에 같이)
const thMinor = `${th} hidden md:table-cell`, tdMinor = `${td} hidden md:table-cell`;

export default async function StatsPage() {
  await connection(); // node:sqlite 동기 조회 → 요청 시점 렌더링
  const { rows, asOf } = getHistory();
  const paper = getPaperState();
  const recentFrom = `${Number(asOf.slice(0, 4)) - 1}-01-01`;
  const variantOf = Object.fromEntries(Object.entries(PAPER_TECHNIQUE).map(([v, k]) => [k, v as PaperVariant])) as Record<string, PaperVariant | undefined>;

  const st = getSignalStudy();
  const base = hStats(st.baseline, H10)!;
  const baseTest = hStats(st.baseline.filter((o) => o.date >= SIGNAL_SPLIT), H10)!;
  const baseTouch = touchStats(st.baseline)!;
  const signals = SIGNALS.map((sg) => {
    const outs = st.byKey.get(sg.key)!;
    return { sg, all: hStats(outs, H10), test: hStats(outs.filter((o) => o.date >= SIGNAL_SPLIT), H10), touch: touchStats(outs) };
  }).sort((a, b) => (b.test?.win ?? 0) - (a.test?.win ?? 0));
  // 승률 눈금 범위: 모든 신호·기준선·50%가 들어가게 5% 단위로
  const wins = [...signals.map((x) => x.test?.win).filter((w): w is number => w != null), baseTest.win, 0.5];
  const lo = Math.floor((Math.min(...wins) - 0.01) * 20) / 20, hi = Math.ceil((Math.max(...wins) + 0.01) * 20) / 20;
  const above = signals.filter((x) => x.test && x.test.win > baseTest.win).length;
  const over50 = signals.filter((x) => x.test && x.test.win > 0.5).length;

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-[1.75rem] font-semibold tracking-tight">통계</h1>
        <p className="mt-1 max-w-[72ch] text-sm text-muted-foreground">모든 수익률은 <Term k="fee">수수료</Term>·<Term k="slippage">슬리피지</Term> 차감 후, 기준일 {asOf}. 용어가 낯설면 <Link href="/guide/terms" className="underline">용어 사전</Link>. 이름을 누르면 자세한 내용(기법은 기법 검증 기록, 신호는 차트 가이드)으로 이동합니다.</p>
      </div>

      <WinStrip
        lo={lo} hi={hi} base={baseTest.win} since={SIGNAL_SPLIT.slice(0, 4)}
        rows={SIGNAL_GROUPS.map((g) => ({ group: g, dots: signals.filter((x) => x.sg.group === g && x.test).map((x) => ({ key: x.sg.key, name: x.sg.name, win: x.test!.win })) }))}
        summary={`신호 ${signals.length}개 중 기준선보다 높은 것 ${above}개, 승률 50%를 넘은 것 ${over50}개.`}
      />

      <Link href="/trading" className="block rounded-md border bg-card px-4 py-4 transition-colors hover:border-ring sm:px-6">
        <div className="text-lg font-semibold tracking-tight">가상 투자자 리그 →</div>
        <p className="mt-1 max-w-[72ch] text-sm text-muted-foreground">매매 기법 하나씩을 고른 투자자들이 각자 100만 원으로 전 종목을 가상 매매합니다. 투자자별 계좌·승률, 매매 기법 목록, 4주마다 실시간 성적으로 선발.</p>
      </Link>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold tracking-tight">매매 기법</h2>
        <div className="overflow-x-auto rounded-md border bg-card">
          <table className="tabular w-full whitespace-nowrap text-sm">
            <thead className="border-b border-border text-xs text-muted-foreground ">
              <tr>
                <th className="px-3 py-2.5 text-left font-medium">기법</th>
                <th className="px-3 py-2.5 text-left font-medium" title={`통과 기준: 시작 후 ${PAPER_MIN_DAYS}일 + 청산 ${PAPER_MIN_TRADES}건`}>실시간 가상매매</th>
                <th className={th}><Term k="winrate">전체 승률</Term><div className="font-normal text-muted-foreground">전 기간</div></th>
                <th className={th}><Term k="train-test">검증</Term> 승률<div className="font-normal text-muted-foreground">{SPLIT.slice(0, 4)}~</div></th>
                <th className={th}>검증 <Term k="expectancy">거래당</Term><div className="font-normal text-muted-foreground">{SPLIT.slice(0, 4)}~</div></th>
                <th className={thMinor}>최근 2년 거래당<div className="font-normal text-muted-foreground">{recentFrom.slice(0, 4)}~</div></th>
                <th className={thMinor}>검증 청산</th>
              </tr>
            </thead>
            <tbody>
              {TECHNIQUES.map((t) => {
                const mine = rows.filter((r) => r.techniqueKey === t.key);
                const sim = mine.filter((r) => r.source === "sim");
                const all = summarize(asTrades(sim));
                const test = summarize(asTrades(sim.filter((r) => r.signalDate >= SPLIT)));
                const recent = summarize(asTrades(sim.filter((r) => r.signalDate >= recentFrom)));
                const live = summarize(asTrades(mine.filter((r) => r.source === "live")));
                const v = variantOf[t.key];
                const start = v ? paper.startDate[v] : null;
                const days = start ? Math.round((Date.parse(asOf) - Date.parse(start)) / 86_400_000) + 1 : 0;
                return (
                  <tr key={t.key} className="border-b border-border/60 last:border-0 ">
                    <td className="px-3 py-2">
                      <Link href={`/stats/records?t=${t.key}`} className="font-medium hover:underline" title={t.name}>{t.name.split(" (")[0]}</Link>
                      <div className="mt-1"><span className={`rounded px-1.5 py-0.5 text-xs font-medium ${STATUS_STYLE[t.status]}`}>{STATUS_LABEL[t.status]}</span></div>
                    </td>
                    <td className="px-3 py-2 text-xs whitespace-normal">
                      {!v ? <span className="text-muted-foreground">안 함</span> : !start ? <span className="text-muted-foreground">기록 없음 (이 PC)</span> : (
                        <Link href={`/stats/records?src=live&t=${t.key}`} className="hover:underline">
                          {days}/{PAPER_MIN_DAYS}일 · {live?.n ?? 0}/{PAPER_MIN_TRADES}건{live && <> · 승률 {pct(live.winRate)} · <span className={diffClass(live.expectancy)}>{pp(live.expectancy, 2)}</span></>}
                        </Link>
                      )}
                    </td>
                    <td className={`${td} font-semibold`}>{pct(all?.winRate)}<div className="text-xs font-normal text-muted-foreground">{all?.n.toLocaleString() ?? 0}건</div></td>
                    <td className={`${td} font-semibold`}>{pct(test?.winRate)}</td>
                    <td className={`${td} ${diffClass(test?.expectancy)}`}>{pp(test?.expectancy, 2)}</td>
                    <td className={`${tdMinor} ${diffClass(recent?.expectancy)}`}>{pp(recent?.expectancy, 2)}</td>
                    <td className={`${tdMinor} text-muted-foreground`}>{test?.n.toLocaleString() ?? 0}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold tracking-tight">차트 신호 <span className="text-sm font-normal text-muted-foreground">· 신호 다음 날 시가에 사서 10일 보유 · 검증 승률 높은 순</span></h2>
        <div className="overflow-x-auto rounded-md border bg-card">
          <table className="tabular w-full whitespace-nowrap text-sm">
            <thead className="border-b border-border text-xs text-muted-foreground ">
              <tr>
                <th className="px-3 py-2.5 text-left font-medium">신호</th>
                <th className={th}>검증 승률<div className="font-normal text-muted-foreground">{SIGNAL_SPLIT.slice(0, 4)}~</div></th>
                <th className={th} title="같은 기간 아무 날이나 샀을 때와의 승률 차이">기준선 대비<div className="font-normal text-muted-foreground">검증</div></th>
                <th className={thMinor}>전체 승률</th>
                <th className={thMinor} title="같은 기간 아무 날이나 샀을 때와의 승률 차이">기준선 대비<div className="font-normal text-muted-foreground">전체</div></th>
                <th className={thMinor}>전체 평균</th>
                <th className={thMinor} title={`${TOUCH_DAYS}일 안에 +${TOUCH * 100}%가 −${TOUCH * 100}%보다 먼저 닿은 비율`}>+{TOUCH * 100}% 먼저</th>
                <th className={thMinor}>표본</th>
              </tr>
            </thead>
            <tbody>
              <tr className="border-b border-border bg-muted/60 text-muted-foreground">
                <td className="px-3 py-2">기준선 <span className="text-xs">(아무 날이나 샀을 때)</span></td>
                <td className={td}>{pct(baseTest.win)}</td>
                <td className={td}>—</td>
                <td className={tdMinor}>{pct(base.win)}</td>
                <td className={tdMinor}>—</td>
                <td className={tdMinor}>{pp(base.mean, 2)}</td>
                <td className={tdMinor}>{pct(baseTouch.tp)}</td>
                <td className={tdMinor}>{base.n.toLocaleString()}</td>
              </tr>
              {signals.map(({ sg, all, test, touch }) => (
                <tr key={sg.key} className="border-b border-border/60 last:border-0 ">
                  <td className="px-3 py-2"><Link href={`/guide/${sg.key}`} className="font-medium hover:underline">{sg.name}</Link> <div className="text-xs text-muted-foreground">{sg.group}</div></td>
                  <td className={td}><span className="inline-flex items-center gap-3"><WinScale win={test?.win} base={baseTest.win} min={lo} max={hi} className="hidden sm:inline-block" /><b className="w-12 font-semibold">{pct(test?.win)}</b></span></td>
                  <td className={`${td} ${diffClass(test ? test.win - baseTest.win : null)}`}>{ptp(test ? test.win - baseTest.win : null)}</td>
                  <td className={tdMinor}>{pct(all?.win)}</td>
                  <td className={`${tdMinor} ${diffClass(all ? all.win - base.win : null)}`}>{ptp(all ? all.win - base.win : null)}</td>
                  <td className={`${tdMinor} ${diffClass(all?.mean)}`}>{pp(all?.mean, 2)}</td>
                  <td className={tdMinor}>{pct(touch?.tp)}</td>
                  <td className={`${tdMinor} text-muted-foreground`}>{all?.n.toLocaleString() ?? 0}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-muted-foreground">보유 기간별·연도별 수치와 예시 차트는 신호 이름을 눌러 차트 가이드에서 확인. 과거 결과는 생존종목 기준.</p>
      </section>
    </div>
  );
}

/** 신호별 검증 승률을 한 축에 찍은 분포. 점선 = 기준선, 실선 = 50%. 점을 누르면 차트 가이드로. */
function WinStrip({ rows, lo, hi, base, since, summary }: { rows: { group: string; dots: { key: string; name: string; win: number }[] }[]; lo: number; hi: number; base: number; since: string; summary: string }) {
  const at = winAxis(lo, hi);
  const ticks = Array.from({ length: Math.round((hi - lo) * 20) + 1 }, (_, k) => lo + k * 0.05);
  return (
    <section className="rounded-md border bg-card px-4 pt-4 pb-3 sm:px-6 sm:pt-5">
      <h2 className="text-lg font-semibold tracking-tight">{summary}</h2>
      <p className="mt-1 max-w-[72ch] text-sm text-muted-foreground">
        점 하나가 신호 하나입니다. 신호 다음 날 시가에 사서 10일 보유했을 때 {since}년 이후 승률이고, 점선은 같은 기간 아무 날이나 샀을 때(기준선 {pct(base)}), 실선은 50%입니다.
      </p>
      <div className="mt-5 grid grid-cols-[5.5rem_1fr] gap-x-3 sm:grid-cols-[8rem_1fr]">
        {rows.map((r) => (
          <div key={r.group} className="contents">
            <div className="flex items-center border-t py-2 text-xs font-medium text-muted-foreground sm:text-sm">{r.group}</div>
            <div className="relative h-10 border-t">
              <BaseLine at={at} base={base} />
              <HalfLine at={at} />
              {r.dots.map((d) => (
                <a
                  key={d.key}
                  href={`/guide/${d.key}`}
                  title={`${d.name} ${pct(d.win)}`}
                  aria-label={`${d.name} 승률 ${pct(d.win)}`}
                  className={`absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-card transition-transform hover:scale-150 focus-visible:scale-150 ${d.win >= base ? "bg-up" : "bg-down"}`}
                  style={{ left: at(d.win) }}
                />
              ))}
            </div>
          </div>
        ))}
        <div />
        <div className="relative h-6 border-t text-xs text-muted-foreground">
          {ticks.map((t) => (
            <span key={t} className="tabular absolute top-1 -translate-x-1/2" style={{ left: at(t) }}>{pct(t, 0)}</span>
          ))}
        </div>
      </div>
    </section>
  );
}
