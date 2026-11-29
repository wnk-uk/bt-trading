import Link from "next/link";
import { connection } from "next/server";
import { getSignalStudy, hStats, HORIZONS, SIGNAL_GROUPS, SIGNAL_MIN_ADV, SIGNAL_SPLIT, SIGNALS, COOLDOWN } from "../../lib/signals.mts";
import { getUniverse } from "../../lib/techniques.mts";
import { eok, WinScale } from "../components/ui";
import { buildScenario } from "../../lib/scenarios.mts";
import SignalChart, { SIG_COLOR } from "./SignalChart";
import { diffClass, pct, pp, ptp } from "./fmt";

// 차트 가이드: 차트 분석 기법을 차트 기준으로 설명하고, 과거 데이터에서 신호 뒤 실제로 어떻게 됐는지(회귀분석)를 함께 보여준다.
const H10 = HORIZONS.indexOf(10);

export default async function GuidePage() {
  await connection(); // node:sqlite 동기 조회 → 요청 시점 렌더링
  const { asOf } = getUniverse();
  const st = getSignalStudy();
  const base = hStats(st.baseline, H10)!;
  const baseTest = hStats(st.baseline.filter((o) => o.date >= SIGNAL_SPLIT), H10)!;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[1.75rem] font-semibold tracking-tight">차트 가이드</h1>
        <p className="mt-1 max-w-[72ch] text-sm text-muted-foreground">
          차트 분석에서 많이 쓰는 기법을 &ldquo;차트에서 어떻게 보이는지&rdquo;로 설명하고, 업비트 원화마켓 전 종목 일봉에서 그 모양이 나온 뒤 실제로 어떻게 움직였는지를 함께 보여줍니다.
          신호일 종가로 판정 → 다음 날 시가에 샀다고 가정, 수수료·슬리피지 포함, 기준일 {asOf}. 매매 기법(익절·손절이 붙은 완성된 방식)이 아니라 <b>재료가 되는 신호 하나씩</b>입니다. 용어가 낯설면 <Link href="/guide/terms" className="underline">용어 사전</Link>을 먼저 보세요.
        </p>
      </div>

      <div className="rounded-md border border-border bg-card p-4 text-sm">
        <div className="font-semibold">기준선과 비교해서 읽기</div>
        <p className="mt-1 text-muted-foreground ">
          코인은 비용을 빼면 &ldquo;아무 날이나 사도&rdquo; 승률이 50%보다 낮습니다. 그래서 신호의 가치는 <b>기준선(같은 유동성 조건에서 아무 날이나 샀을 때)</b>보다 나은지로 봅니다.
          기준선: 10일 보유 승률 <b>{pct(base.win)}</b> · 평균 {pp(base.mean)} (2023~ 검증 구간 {pct(baseTest.win)} · {pp(baseTest.mean)}).
          카드의 눈금에서 점선은 기준선, 실선은 50%입니다. 빨간 막대는 기준선보다 나았고 파란 막대는 못했다는 뜻입니다.
        </p>
      </div>

      {SIGNAL_GROUPS.map((g) => (
        <section key={g} className="space-y-3">
          <h2 className="text-lg font-semibold tracking-tight">{g}</h2>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {SIGNALS.filter((s) => s.group === g).map((sg) => {
              const outs = st.byKey.get(sg.key)!;
              const all = hStats(outs, H10);
              const test = hStats(outs.filter((o) => o.date >= SIGNAL_SPLIT), H10);
              return (
                <Link key={sg.key} href={`/guide/${sg.key}`} className="block rounded-md border border-border bg-card p-4 transition-colors hover:border-ring">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-semibold">{sg.name}</span>
                    <span className="tabular text-xs text-muted-foreground">{outs.length.toLocaleString()}회</span>
                  </div>
                  {(() => {
                    const sc = buildScenario(sg.key);
                    if (!sc || sc.signalAt == null) return null;
                    return (
                      <div className="mt-2 overflow-hidden rounded-sm border bg-card">
                        <SignalChart sg={sg} x={sc.ctx} i={sc.signalAt} from={sc.show[0]} to={sc.show[1]} bare marks={[{ i: sc.signalAt - sc.show[0], label: sc.signalLabel, color: SIG_COLOR.signal }]} />
                      </div>
                    );
                  })()}
                  <p className="mt-2 text-sm text-muted-foreground">{sg.chart}</p>
                  <dl className="tabular mt-3 space-y-1.5 border-t pt-3 text-sm">
                    {([["전체", all, base], ["2023~ 검증", test, baseTest]] as const).map(([label, h, b]) => (
                      <div key={label} className="grid grid-cols-[7.5rem_auto_1fr] items-center gap-3">
                        <dt className="text-xs whitespace-nowrap text-muted-foreground">10일 · {label}</dt>
                        <WinScale win={h?.win} base={b.win} />
                        <dd className="whitespace-nowrap">
                          <b className="font-semibold">{pct(h?.win)}</b> <span className={`text-xs ${diffClass(h ? h.win - b.win : null)}`}>{ptp(h ? h.win - b.win : null)}</span>
                          <span className="ml-2 text-xs text-muted-foreground">평균 {pp(h?.mean)}</span>
                        </dd>
                      </div>
                    ))}
                  </dl>
                </Link>
              );
            })}
          </div>
        </section>
      ))}

      <p className="text-xs text-muted-foreground">
        조건: 신호일 20일 평균 거래대금 {eok(SIGNAL_MIN_ADV)} 이상 종목만, 같은 종목·같은 신호는 {COOLDOWN}봉 안에 다시 세지 않음. 괄호 = 같은 기간 기준선과의 승률 차이(%p).
        과거 결과는 생존종목 기준이며, 신호 {SIGNALS.length}개 × 보유기간 {HORIZONS.length}개를 한꺼번에 비교하므로 우연히 좋아 보이는 칸이 섞여 있을 수 있습니다 — 학습·검증 구간이 같은 방향인지 함께 보세요.
      </p>
    </div>
  );
}
