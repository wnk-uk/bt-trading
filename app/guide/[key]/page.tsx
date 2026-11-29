import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { getSignalStudy, hStats, HORIZONS, signalPeriods, SIGNALS, touchStats, TOUCH, TOUCH_DAYS, type Outcome } from "../../../lib/signals.mts";
import { getUniverse } from "../../../lib/techniques.mts";
import { buildScenario } from "../../../lib/scenarios.mts";
import SignalChart, { SIG_COLOR, SignalLegend } from "../SignalChart";
import { Chip, krw, WinScale } from "../../components/ui";
import { diffBg, diffClass, pct, pp, ptp } from "../fmt";

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const C = { tp: "var(--up)", sl: "var(--down)" };

function Box({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-md border bg-card p-4">
      <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
      <div className="mt-2 text-sm text-foreground">{children}</div>
    </section>
  );
}

export default async function SignalGuidePage({ params, searchParams }: PageProps<"/guide/[key]">) {
  await connection(); // node:sqlite 동기 조회 → 요청 시점 렌더링
  const { key } = await params;
  const sp = await searchParams;
  const sg = SIGNALS.find((s) => s.key === key);
  if (!sg) notFound();

  const { asOf, names } = getUniverse();
  const st = getSignalStudy();
  const outs = st.byKey.get(sg.key)!;
  const hRaw = Number(one(sp.h));
  const hi = Math.max(0, HORIZONS.indexOf((HORIZONS as readonly number[]).includes(hRaw) ? (hRaw as (typeof HORIZONS)[number]) : 10));
  const h = HORIZONS[hi];

  // 예시 차트: 지정한 신호(?m=&d=) 또는 20일 결과까지 나온 최근 신호 중 거래대금이 가장 큰 것
  const mSel = one(sp.m), dSel = one(sp.d);
  const recentFull = outs.filter((o) => o.mfe != null);
  const latestDate = recentFull[0]?.date;
  const ex: Outcome | undefined =
    outs.find((o) => o.market === mSel && o.date === dSel) ??
    recentFull.filter((o) => latestDate && Date.parse(latestDate) - Date.parse(o.date) <= 60 * 86_400_000).sort((a, b) => b.adv - a.adv)[0] ??
    outs[0];

  let chart: React.ReactNode = <p className="py-6 text-center text-sm text-muted-foreground">업비트 일봉에서 이 신호가 나온 적이 없어 실제 예시가 없습니다. 위 시나리오 그림을 참고하세요.</p>;
  if (ex) {
    const x = st.ctx.get(ex.market)!;
    const from = Math.max(0, ex.i - 80), to = Math.min(x.c.length - 1, ex.i + TOUCH_DAYS + 5);
    const marks = [
      { i: ex.i - from, label: "신호", color: SIG_COLOR.signal },
      ...(ex.i + 1 <= to ? [{ i: ex.i + 1 - from, label: "진입", color: SIG_COLOR.entry }] : []),
      ...(ex.i + TOUCH_DAYS <= to ? [{ i: ex.i + TOUCH_DAYS - from, label: `+${TOUCH_DAYS}일`, color: SIG_COLOR.end }] : []),
    ];
    const levels = [
      { price: ex.entry * (1 + TOUCH), label: `+${TOUCH * 100}%`, color: C.tp },
      { price: ex.entry * (1 - TOUCH), label: `−${TOUCH * 100}%`, color: C.sl },
    ];
    chart = (
      <>
        <SignalChart sg={sg} x={x} i={ex.i} from={from} to={to} marks={marks} levels={levels} />
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 px-1 text-xs text-muted-foreground">
          <span><b className="text-foreground">{names.get(ex.market) ?? ex.market}</b> {ex.market.replace("KRW-", "")} · 신호 {ex.date} · 진입 {krw(ex.entry)}원</span>
          <SignalLegend sg={sg} />
          <span><span style={{ color: C.tp }}>┅</span>/<span style={{ color: C.sl }}>┅</span> 진입가 ±{TOUCH * 100}%</span>
        </div>
        <div className="mt-1 px-1 text-sm">
          <span className="text-muted-foreground">이 예시의 결과 · </span>
          {HORIZONS.map((hh, k) => <span key={hh} className="mr-3 whitespace-nowrap">{hh}일 <b className={diffClass(ex.ret[k])}>{pp(ex.ret[k])}</b></span>)}
          {ex.touch && <span className="whitespace-nowrap">±{TOUCH * 100}% {ex.touch === "tp" ? "익절선 먼저" : ex.touch === "sl" ? "손절선 먼저" : "둘 다 안 닿음"}</span>}
        </div>
      </>
    );
  }

  const sc = buildScenario(sg.key);
  let scenario: React.ReactNode = null;
  if (sc && sc.signalAt != null) {
    const [from, to] = sc.show;
    scenario = (
      <section className="grid gap-4 rounded-md border bg-card p-4 lg:grid-cols-[3fr_2fr]">
        <div>
          <SignalChart
            sg={sg} x={sc.ctx} i={sc.signalAt} from={from} to={to} bare
            marks={[
              { i: sc.signalAt - from, label: sc.signalLabel, color: SIG_COLOR.signal },
              ...(sc.signalAt + 1 <= to ? [{ i: sc.signalAt + 1 - from, label: "다음 날 시가 매수", color: SIG_COLOR.entry }] : []),
            ]}
          />
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 px-1 text-xs text-muted-foreground"><SignalLegend sg={sg} /></div>
        </div>
        <div>
          <h2 className="text-lg font-semibold tracking-tight">차트에서 이렇게 나타납니다</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">이상적인 모양을 순서대로 그린 시나리오입니다.</p>
          <ol className="mt-3 space-y-3">
            {sc.steps.map((t, k) => (
              <li key={t} className="flex gap-3">
                <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-info-soft text-sm font-bold text-info">{k + 1}</span>
                <span className="leading-relaxed">{t}</span>
              </li>
            ))}
          </ol>
          <p className="mt-4 text-xs text-muted-foreground">설명용 가상 캔들입니다. 이 그림도 실제 판정 규칙으로 신호가 뜨는 것을 확인했습니다 (npm run test:signals).</p>
        </div>
      </section>
    );
  }

  const years = [...new Set(st.baseline.map((o) => o.date.slice(0, 4)))].sort();
  const periods = signalPeriods(asOf, years);
  const tS = touchStats(outs), tB = touchStats(st.baseline);
  const th = "px-3 py-2 text-right font-medium";
  const td = "px-3 py-1.5 text-right";

  return (
    <div className="space-y-6">
      <div className="text-sm text-muted-foreground"><Link href="/guide" className="hover:underline">차트 가이드</Link> / {sg.group}</div>
      <div>
        <h1 className="text-[1.75rem] font-semibold tracking-tight">{sg.name}</h1>
        <p className="mt-1 max-w-[72ch] text-muted-foreground">{sg.chart}</p>
      </div>

      {scenario}

      <section className="rounded-md border bg-card p-4">
        <h2 className="text-lg font-semibold tracking-tight">실제 예시</h2>
        <p className="mb-3 mt-0.5 text-sm text-muted-foreground">업비트 일봉입니다. 아래 최근 신호 표에서 다른 예시를 고를 수 있습니다.</p>
        {chart}
      </section>

      <div className="grid gap-4 lg:grid-cols-3">
        <Box title="판정 조건 (이 프로젝트의 계산)">
          <ul className="list-disc space-y-1 pl-5">{sg.rule.map((r) => <li key={r}>{r}</li>)}</ul>
          <p className="mt-2 text-xs text-muted-foreground">모두 신호일 종가까지의 봉만 사용 (npm run test:signals로 미래 데이터 누출 없음 확인).</p>
        </Box>
        <Box title="해석 · 쓰는 법">
          <ul className="list-disc space-y-1 pl-5">{sg.read.map((r) => <li key={r}>{r}</li>)}</ul>
        </Box>
        <Box title="주의할 점">
          <ul className="list-disc space-y-1 pl-5">{sg.traps.map((r) => <li key={r}>{r}</li>)}</ul>
        </Box>
      </div>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold tracking-tight">보유 기간별 결과 <span className="text-sm font-normal text-muted-foreground">전체 기간</span></h2>
        <div className="overflow-x-auto rounded-md border bg-card">
          <table className="tabular w-full whitespace-nowrap text-sm">
            <thead className="border-b border-border text-xs text-muted-foreground ">
              <tr>
                <th className="px-3 py-2 text-left font-medium">보유 기간</th>
                <th className={th}>표본</th><th className={th}>승률</th><th className={th}>기준선 승률</th><th className={th}>차이</th>
                <th className={th}>평균</th><th className={th}>기준선 평균</th><th className={th}>중앙값</th><th className={th} title="가장 크게 번 1% 제외">상위 1% 제외</th>
              </tr>
            </thead>
            <tbody>
              {HORIZONS.map((hh, k) => {
                const s = hStats(outs, k), b = hStats(st.baseline, k);
                const d = s && b ? s.win - b.win : null;
                return (
                  <tr key={hh} className={`border-b border-border/60 last:border-0  ${hh === h ? "font-semibold" : ""}`}>
                    <td className="px-3 py-1.5"><Link href={`/guide/${sg.key}?h=${hh}`} className="hover:underline">{hh}일 뒤 종가</Link></td>
                    <td className={td}>{s?.n.toLocaleString() ?? 0}</td>
                    <td className={td}><span className="inline-flex items-center gap-3">{b && <WinScale win={s?.win} base={b.win} className="hidden md:inline-block" />}<span className="w-12">{pct(s?.win)}</span></span></td>
                    <td className={`${td} text-muted-foreground`}>{pct(b?.win)}</td>
                    <td className={`${td} ${diffClass(d)}`} style={diffBg(d, 0.1)}>{ptp(d)}</td>
                    <td className={`${td} ${diffClass(s?.mean)}`}>{pp(s?.mean, 2)}</td>
                    <td className={`${td} text-muted-foreground`}>{pp(b?.mean, 2)}</td>
                    <td className={`${td} ${diffClass(s?.median)}`}>{pp(s?.median, 2)}</td>
                    <td className={`${td} ${diffClass(s?.trim)}`}>{pp(s?.trim, 2)}</td>
                  </tr>
                );
              })}
              <tr className="border-t border-border ">
                <td className="px-3 py-1.5">±{TOUCH * 100}% 먼저 닿기 ({TOUCH_DAYS}일)</td>
                <td className={td}>{tS?.n.toLocaleString() ?? 0}</td>
                <td className={td} title="익절선(+10%)에 먼저 닿은 비율">{pct(tS?.tp)}</td>
                <td className={`${td} text-muted-foreground`}>{pct(tB?.tp)}</td>
                <td className={`${td} ${diffClass(tS && tB ? tS.tp - tB.tp : null)}`} style={diffBg(tS && tB ? tS.tp - tB.tp : null, 0.1)}>{ptp(tS && tB ? tS.tp - tB.tp : null)}</td>
                <td colSpan={4} className="min-w-72 px-3 py-1.5 text-left text-xs whitespace-normal text-muted-foreground">
                  손절선 먼저 {pct(tS?.sl)} · 둘 다 안 닿음 {pct(tS?.none)} · {TOUCH_DAYS}일 안 최대 상승폭 중앙값 {pp(tS?.mfe)} / 최대 하락폭 중앙값 {pp(tS?.mae)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-2">
        <div className="flex flex-wrap items-baseline gap-2">
          <h2 className="text-lg font-semibold tracking-tight">기간별 결과 <span className="text-sm font-normal text-muted-foreground">{h}일 보유</span></h2>
          {HORIZONS.map((hh) => (
            <Chip key={hh} href={`/guide/${sg.key}?h=${hh}`} on={hh === h} size="sm">{hh}일</Chip>
          ))}
        </div>
        <div className="overflow-x-auto rounded-md border bg-card">
          <table className="tabular w-full whitespace-nowrap text-sm">
            <thead className="border-b border-border text-xs text-muted-foreground ">
              <tr>
                <th className="px-3 py-2 text-left font-medium">기간 (신호일)</th>
                <th className={th}>표본</th><th className={th}>승률</th><th className={th}>기준선 승률</th><th className={th}>차이</th>
                <th className={th}>평균</th><th className={th}>기준선 평균</th><th className={th}>상위 1% 제외</th>
              </tr>
            </thead>
            <tbody>
              {periods.map((p) => {
                const s = hStats(outs.filter(p.pick), hi), b = hStats(st.baseline.filter(p.pick), hi);
                const d = s && b ? s.win - b.win : null;
                return (
                  <tr key={p.key} className={`border-b border-border/60 last:border-0  ${(s?.n ?? 0) < 30 ? "opacity-60" : ""} ${["all", "train", "test", "recent"].includes(p.key) ? "font-medium" : ""}`}>
                    <td className="px-3 py-1.5">{p.label}{p.sub && <span className="ml-1 text-xs text-muted-foreground">{p.sub}</span>}</td>
                    <td className={td}>{s?.n.toLocaleString() ?? 0}</td>
                    <td className={td}>{pct(s?.win)}</td>
                    <td className={`${td} text-muted-foreground`}>{pct(b?.win)}</td>
                    <td className={`${td} ${diffClass(d)}`} style={diffBg(d, 0.1)}>{ptp(d)}</td>
                    <td className={`${td} ${diffClass(s?.mean)}`}>{pp(s?.mean, 2)}</td>
                    <td className={`${td} text-muted-foreground`}>{pp(b?.mean, 2)}</td>
                    <td className={`${td} ${diffClass(s?.trim)}`}>{pp(s?.trim, 2)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-muted-foreground">표본 30건 미만은 흐리게. 학습(~2022)과 검증(2023~)에서 차이가 같은 방향이어야 우연이 아닐 가능성이 큽니다.</p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold tracking-tight">최근 신호 {Math.min(40, outs.length)}건</h2>
        <div className="overflow-x-auto rounded-md border bg-card">
          <table className="tabular w-full whitespace-nowrap text-sm">
            <thead className="border-b border-border text-xs text-muted-foreground ">
              <tr>
                <th className="px-3 py-2 text-left font-medium">신호일</th>
                <th className="px-3 py-2 text-left font-medium">종목</th>
                <th className={th}>진입가</th>
                {HORIZONS.map((hh) => <th key={hh} className={th}>{hh}일</th>)}
                <th className={th}>±{TOUCH * 100}%</th>
                <th className="px-3 py-2"></th>
              </tr>
            </thead>
            <tbody>
              {outs.slice(0, 40).map((o) => {
                const on = ex && o.market === ex.market && o.date === ex.date;
                return (
                  <tr key={`${o.market}-${o.date}`} className={`border-b border-border/60 last:border-0  ${on ? "bg-info-soft" : ""}`}>
                    <td className="px-3 py-1.5">{o.date}</td>
                    <td className="px-3 py-1.5"><Link href={`/stats/records?m=${encodeURIComponent(o.market)}`} className="hover:underline">{names.get(o.market) ?? o.market}</Link> <span className="text-xs text-muted-foreground">{o.market.replace("KRW-", "")}</span></td>
                    <td className={td}>{krw(o.entry)}</td>
                    {o.ret.map((r, k) => <td key={k} className={`${td} ${diffClass(r)}`}>{pp(r)}</td>)}
                    <td className={`${td} ${o.touch === "tp" ? "text-up" : o.touch === "sl" ? "text-down" : "text-muted-foreground"}`}>{o.touch === "tp" ? "익절선" : o.touch === "sl" ? "손절선" : o.touch === "none" ? "없음" : "진행 중"}</td>
                    <td className="px-3 py-1.5"><Link href={`/guide/${sg.key}?${new URLSearchParams({ m: o.market, d: o.date, ...(h !== 10 ? { h: String(h) } : {}) })}`} className="text-xs text-info hover:underline ">차트 보기</Link></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-muted-foreground">수익률 = 다음 날 시가에 사서 N일 뒤 종가에 판다고 가정, 수수료·슬리피지 차감. 기준일 {asOf}. &ldquo;—&rdquo;는 아직 N일이 지나지 않음.</p>
      </section>
    </div>
  );
}
