import Link from "next/link";
import { connection } from "next/server";
import { asTrades, getHistory } from "../../lib/history.mts";
import { getPaperState, PAPER_MIN_DAYS, PAPER_MIN_TRADES, type PaperVariant } from "../../lib/paper.mts";
import { PAPER_TECHNIQUE, SPLIT, STATUS_LABEL, TECHNIQUES } from "../../lib/techniques.mts";
import { summarize } from "../../lib/strategy.mts";
import { getSignalStudy, hStats, HORIZONS, SIGNAL_SPLIT, SIGNALS, touchStats, TOUCH, TOUCH_DAYS } from "../../lib/signals.mts";
import { STATUS_STYLE } from "../components/ui";
import { diffClass, pct, pp, ptp } from "../guide/fmt";

// 통계: 한 줄에 하나씩 핵심 수치만. 자세한 기간·연도별 수치는 기법 → 매매 히스토리, 신호 → 차트 가이드에서.
const H10 = HORIZONS.indexOf(10);
const th = "px-3 py-2.5 text-right font-medium";
const td = "px-3 py-2 text-right";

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

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">통계</h1>
        <p className="mt-1 text-sm text-muted-foreground">모든 수익률은 수수료·슬리피지 차감 후, 기준일 {asOf}. 이름을 누르면 자세한 내용(기법 → 매매 히스토리, 신호 → 차트 가이드)으로 이동합니다.</p>
      </div>

      <section className="space-y-2">
        <h2 className="font-semibold">매매 기법</h2>
        <div className="overflow-x-auto rounded-xl border bg-card shadow-sm">
          <table className="tabular w-full whitespace-nowrap text-sm">
            <thead className="border-b border-border text-xs text-muted-foreground ">
              <tr>
                <th className="px-3 py-2.5 text-left font-medium">기법</th>
                <th className="px-3 py-2.5 text-left font-medium" title={`통과 기준: 시작 후 ${PAPER_MIN_DAYS}일 + 청산 ${PAPER_MIN_TRADES}건`}>실시간 가상매매</th>
                <th className={th}>검증 승률<div className="font-normal text-muted-foreground">{SPLIT.slice(0, 4)}~</div></th>
                <th className={th}>검증 거래당<div className="font-normal text-muted-foreground">{SPLIT.slice(0, 4)}~</div></th>
                <th className={th}>최근 2년 거래당<div className="font-normal text-muted-foreground">{recentFrom.slice(0, 4)}~</div></th>
                <th className={th}>검증 청산</th>
              </tr>
            </thead>
            <tbody>
              {TECHNIQUES.map((t) => {
                const mine = rows.filter((r) => r.techniqueKey === t.key);
                const sim = mine.filter((r) => r.source === "sim");
                const test = summarize(asTrades(sim.filter((r) => r.signalDate >= SPLIT)));
                const recent = summarize(asTrades(sim.filter((r) => r.signalDate >= recentFrom)));
                const live = summarize(asTrades(mine.filter((r) => r.source === "live")));
                const v = variantOf[t.key];
                const start = v ? paper.startDate[v] : null;
                const days = start ? Math.round((Date.parse(asOf) - Date.parse(start)) / 86_400_000) + 1 : 0;
                return (
                  <tr key={t.key} className="border-b border-border/60 last:border-0 ">
                    <td className="px-3 py-2">
                      <Link href={`/history?t=${t.key}`} className="font-medium hover:underline" title={t.name}>{t.name.split(" (")[0]}</Link>
                      <div className="mt-1"><span className={`rounded px-1.5 py-0.5 text-xs font-medium ${STATUS_STYLE[t.status]}`}>{STATUS_LABEL[t.status]}</span></div>
                    </td>
                    <td className="px-3 py-2 text-xs">
                      {!v ? <span className="text-muted-foreground">안 함</span> : !start ? <span className="text-muted-foreground">기록 없음 (이 PC)</span> : (
                        <Link href={`/history?src=live&t=${t.key}`} className="hover:underline">
                          {days}/{PAPER_MIN_DAYS}일 · {live?.n ?? 0}/{PAPER_MIN_TRADES}건{live && <> · 승률 {pct(live.winRate)} · <span className={diffClass(live.expectancy)}>{pp(live.expectancy, 2)}</span></>}
                        </Link>
                      )}
                    </td>
                    <td className={`${td} font-semibold`}>{pct(test?.winRate)}</td>
                    <td className={`${td} ${diffClass(test?.expectancy)}`}>{pp(test?.expectancy, 2)}</td>
                    <td className={`${td} ${diffClass(recent?.expectancy)}`}>{pp(recent?.expectancy, 2)}</td>
                    <td className={`${td} text-muted-foreground`}>{test?.n.toLocaleString() ?? 0}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-2">
        <h2 className="font-semibold">차트 신호 <span className="text-sm font-normal text-muted-foreground">· 신호 다음 날 시가에 사서 10일 보유 · 검증 승률 높은 순</span></h2>
        <div className="overflow-x-auto rounded-xl border bg-card shadow-sm">
          <table className="tabular w-full whitespace-nowrap text-sm">
            <thead className="border-b border-border text-xs text-muted-foreground ">
              <tr>
                <th className="px-3 py-2.5 text-left font-medium">신호</th>
                <th className={th}>검증 승률<div className="font-normal text-muted-foreground">{SIGNAL_SPLIT.slice(0, 4)}~</div></th>
                <th className={th} title="같은 기간 아무 날이나 샀을 때와의 승률 차이">기준선 대비<div className="font-normal text-muted-foreground">검증</div></th>
                <th className={th}>전체 승률</th>
                <th className={th} title="같은 기간 아무 날이나 샀을 때와의 승률 차이">기준선 대비<div className="font-normal text-muted-foreground">전체</div></th>
                <th className={th}>전체 평균</th>
                <th className={th} title={`${TOUCH_DAYS}일 안에 +${TOUCH * 100}%가 −${TOUCH * 100}%보다 먼저 닿은 비율`}>+{TOUCH * 100}% 먼저</th>
                <th className={th}>표본</th>
              </tr>
            </thead>
            <tbody>
              <tr className="border-b border-border bg-muted/60 text-muted-foreground">
                <td className="px-3 py-2">기준선 <span className="text-xs">(아무 날이나 샀을 때)</span></td>
                <td className={td}>{pct(baseTest.win)}</td>
                <td className={td}>—</td>
                <td className={td}>{pct(base.win)}</td>
                <td className={td}>—</td>
                <td className={td}>{pp(base.mean, 2)}</td>
                <td className={td}>{pct(baseTouch.tp)}</td>
                <td className={td}>{base.n.toLocaleString()}</td>
              </tr>
              {signals.map(({ sg, all, test, touch }) => (
                <tr key={sg.key} className="border-b border-border/60 last:border-0 ">
                  <td className="px-3 py-2"><Link href={`/guide/${sg.key}`} className="font-medium hover:underline">{sg.name}</Link> <div className="text-xs text-muted-foreground">{sg.group}</div></td>
                  <td className={`${td} font-semibold`}>{pct(test?.win)}</td>
                  <td className={`${td} ${diffClass(test ? test.win - baseTest.win : null)}`}>{ptp(test ? test.win - baseTest.win : null)}</td>
                  <td className={td}>{pct(all?.win)}</td>
                  <td className={`${td} ${diffClass(all ? all.win - base.win : null)}`}>{ptp(all ? all.win - base.win : null)}</td>
                  <td className={`${td} ${diffClass(all?.mean)}`}>{pp(all?.mean, 2)}</td>
                  <td className={td}>{pct(touch?.tp)}</td>
                  <td className={`${td} text-muted-foreground`}>{all?.n.toLocaleString() ?? 0}</td>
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
