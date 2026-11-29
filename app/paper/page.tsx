import Link from "next/link";
import { connection } from "next/server";
import { closedPaperTrades, getPaperState, PAPER_LABEL, PAPER_MIN_DAYS, PAPER_MIN_TRADES, PAPER_VARIANTS, type PaperRow, type PaperVariant, type WatchEvent } from "../../lib/paper.mts";
import { getTechniqueTrades, getUniverse, PAPER_TECHNIQUE, TECHNIQUES } from "../../lib/techniques.mts";
import { explainTrade } from "../../lib/explain.mts";
import { TPSL_VARIANTS, isTpslVariant, tpslPrices } from "../../lib/exits.mts";
import { runSim } from "../../lib/sim.mts";
import { ADV_WEIGHTS, BASE_STAKE, CAP_WEIGHTS, MAX_ADV_SHARE, advTier, capTier } from "../../lib/sizing.mts";
import { COST, SLIP_TIERS, netReturn, sellFill, summarize, VARIANTS, VARIANT_LABEL, type Stats } from "../../lib/strategy.mts";
import { REGIME_MA_DAYS } from "../../lib/queries.mts";
import { Stat, eok, krw, retClass, signedPct } from "../components/ui";

const pct = (x: number | null | undefined, d = 1) => (x == null ? "—" : `${(x * 100).toFixed(d)}%`);
const DAY = 86_400_000;

const METRICS: { label: string; hint: string; get: (s: Stats) => React.ReactNode; signed?: (s: Stats) => number }[] = [
  { label: "청산 거래", hint: "청산까지 끝난 거래 수", get: (s) => s.n.toLocaleString() },
  { label: "승률", hint: "비용 차감 후 수익이 난 거래 비율", get: (s) => pct(s.winRate) },
  { label: "평균 이익 / 손실", hint: "이긴 거래 평균 / 진 거래 평균", get: (s) => `${signedPct(s.avgWin)} / ${signedPct(s.avgLoss)}` },
  { label: "손익비", hint: "평균 이익 ÷ |평균 손실|", get: (s) => (Number.isFinite(s.payoff) ? s.payoff.toFixed(2) : "—") },
  { label: "기대수익 (거래당)", hint: "비용 차감 순수익률 평균", get: (s) => signedPct(s.expectancy, 2), signed: (s) => s.expectancy },
  { label: "└ 상위 1% 거래 제외", hint: "소수 대박 거래 의존도 확인", get: (s) => signedPct(s.expectancyTrim, 2), signed: (s) => s.expectancyTrim },
  { label: "중앙값", hint: "가운데 거래의 수익률", get: (s) => signedPct(s.median, 2), signed: (s) => s.median },
  { label: "BTC 대비 (거래당)", hint: "같은 보유 기간 BTC 수익률을 뺀 평균", get: (s) => signedPct(s.excessVsBtc, 2), signed: (s) => s.excessVsBtc ?? 0 },
  { label: "평균 보유일", hint: "", get: (s) => s.avgDays.toFixed(1) },
  { label: "t값", hint: "동시 진입이 많아 과대평가될 수 있음", get: (s) => s.t.toFixed(2) },
];

function Progress({ label, value, target, unit }: { label: string; value: number; target: number; unit: string }) {
  const done = value >= target;
  return (
    <div>
      <div className="flex justify-between text-xs">
        <span className="text-zinc-500">{label}</span>
        <span className={`tabular ${done ? "font-semibold text-emerald-600 dark:text-emerald-400" : ""}`}>
          {value} / {target}{unit} {done && "✓"}
        </span>
      </div>
      <div className="mt-1 h-2 rounded-full bg-zinc-200 dark:bg-zinc-800">
        <div className={`h-2 rounded-full ${done ? "bg-emerald-500" : "bg-zinc-500"}`} style={{ width: `${Math.min(100, (value / target) * 100)}%` }} />
      </div>
    </div>
  );
}

function StatsTable({ columns }: { columns: { title: React.ReactNode; stats: Stats | null }[] }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
      <table className="tabular w-full text-sm">
        <thead className="border-b border-zinc-200 text-xs text-zinc-500 dark:border-zinc-800">
          <tr>
            <th className="px-4 py-2.5 text-left font-medium">지표</th>
            {columns.map((c, i) => <th key={i} className="px-4 py-2.5 text-right font-medium">{c.title}</th>)}
          </tr>
        </thead>
        <tbody>
          {METRICS.map((m) => (
            <tr key={m.label} className="border-b border-zinc-100 last:border-0 dark:border-zinc-900">
              <td className="px-4 py-2" title={m.hint}>{m.label}</td>
              {columns.map((c, i) => (
                <td key={i} className={`px-4 py-2 text-right ${c.stats && m.signed ? retClass(m.signed(c.stats)) : ""}`}>
                  {c.stats ? m.get(c.stats) : "—"}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 실시간 가상매매 행별 "투입 이유" 한 줄 (거래 상세와 같은 설명 함수). */
function reasons(rows: PaperRow[]) {
  const { u } = getUniverse();
  const btc = u.series.find((x) => x.market === "KRW-BTC")!;
  return new Map(
    rows.map((r) => {
      const s = u.series.find((x) => x.market === r.market);
      const t = TECHNIQUES.find((x) => x.key === PAPER_TECHNIQUE[r.variant])!;
      return [r.id, s ? explainTrade(t.how, s, btc, { signalDate: r.signal_date, entryDate: r.entry_date, exitDate: r.exit_date, closed: r.ret != null }).summary : ""];
    }),
  );
}

function PositionTable({ rows, lastClose, watch }: { rows: PaperRow[]; lastClose: Map<string, number>; watch: Map<number, WatchEvent> }) {
  const why = reasons(rows);
  if (!rows.length) return <p className="text-sm text-zinc-500">없음</p>;
  return (
    <div className="overflow-x-auto rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
      <table className="tabular w-full whitespace-nowrap text-sm">
        <thead className="border-b border-zinc-200 text-xs text-zinc-500 dark:border-zinc-800">
          <tr>
            <th className="px-4 py-2.5 text-left font-medium">종목</th>
            <th className="px-4 py-2.5 text-left font-medium">방식</th>
            <th className="px-4 py-2.5 text-left font-medium">신호일</th>
            <th className="px-4 py-2.5 text-right font-medium">진입가</th>
            <th className="px-4 py-2.5 text-right font-medium">현재가 / 청산가</th>
            <th className="px-4 py-2.5 text-right font-medium">수익률</th>
            <th className="px-4 py-2.5 text-right font-medium" title="투입액 → 손익(원). 마우스를 올리면 비중 근거">투입 → 손익</th>
            <th className="px-4 py-2.5 text-left font-medium">상태</th>
            <th className="px-4 py-2.5 text-left font-medium">투입 이유</th>
            <th className="px-4 py-2.5 text-left font-medium">상세</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const cur = r.exit_price ?? lastClose.get(r.market) ?? null;
            // 미청산은 지금 판다고 가정해 매도 수수료·슬리피지까지 차감
            const ret = r.ret ?? (r.entry_price && cur ? netReturn(r.entry_price, sellFill(cur, r.slip!)) : null);
            let status = r.ret != null ? `청산 ${r.exit_date}` : r.exit_signal_date ? "청산 대기 (다음 시가)" : r.entry_price ? `보유 (${r.entry_date}~)` : "진입 대기 (다음 시가)";
            if (isTpslVariant(r.variant) && r.entry_price && r.ret == null) {
              const { tpPx, slPx } = tpslPrices(r.entry_price / (1 + r.slip!), TPSL_VARIANTS[r.variant].exit);
              status += ` · 익절 ${krw(tpPx)} / 손절 ${krw(slPx)}`;
            }
            const w = watch.get(r.id);
            if (w) status += ` · 실시간 감시: ${w.kind === "tp" ? "익절" : "손절"} 먼저 (${krw(w.price)}, ${w.trade_at.slice(0, 16).replace("T", " ")} UTC)`;
            return (
              <tr key={r.id} className="border-b border-zinc-100 last:border-0 dark:border-zinc-900">
                <td className="px-4 py-2"><Link href={`/coin/${r.market}`} className="hover:underline">{r.market.replace("KRW-", "")}</Link></td>
                <td className="px-4 py-2 text-xs text-zinc-500">{PAPER_LABEL[r.variant]}</td>
                <td className="px-4 py-2">{r.signal_date}</td>
                <td className="px-4 py-2 text-right">{r.entry_price ? krw(r.entry_price) : "—"}</td>
                <td className="px-4 py-2 text-right">{cur && r.entry_price ? krw(cur) : "—"}</td>
                <td className={`px-4 py-2 text-right ${retClass(ret)}`}>{signedPct(ret, 2)}</td>
                <td className="px-4 py-2 text-right text-xs" title={`${advTier(r.adv).label} · ${capTier(r.mcap)!.label}${r.mcap ? ` (${eok(r.mcap)})` : ""} · 슬리피지 ${((r.slip ?? 0) * 100).toFixed(1)}%`}>
                  {r.stake != null ? `${krw(r.stake)}원` : "—"}
                  <div className={retClass(ret)}>{ret != null && r.stake != null ? `${ret >= 0 ? "+" : "−"}${krw(Math.abs(Math.round(r.stake * ret)))}원` : ""}</div>
                </td>
                <td className="px-4 py-2 text-xs text-zinc-500">{status}</td>
                <td className="min-w-72 px-4 py-2 text-xs whitespace-normal">{why.get(r.id)}</td>
                <td className="px-4 py-2 whitespace-nowrap"><Link href={`/trade?id=${r.id}`} className="text-xs text-sky-600 hover:underline dark:text-sky-400">상세 →</Link></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export default async function PaperPage() {
  await connection(); // node:sqlite 동기 조회 → 요청 시점 렌더링
  const paper = getPaperState();
  const sim = runSim();
  const elapsed = (v: PaperVariant) => {
    const s = paper.startDate[v];
    return s ? Math.round((Date.parse(paper.asOf) - Date.parse(s)) / DAY) : 0;
  };
  const started = PAPER_VARIANTS.some((v) => paper.startDate[v]);
  const live = Object.fromEntries(PAPER_VARIANTS.map((v) => [v, summarize(closedPaperTrades(paper.rows, v))])) as Record<PaperVariant, Stats | null>;
  const hist: Record<PaperVariant, Stats | null> = {
    regime: sim.variants.regime.stats,
    noregime: sim.variants.noregime.stats,
    ext10: sim.variants.ext10.stats,
    "bo-tpsl": summarize(getTechniqueTrades("breakout-tpsl")!.trades),
    "bo-tight": summarize(getTechniqueTrades("breakout-tight")!.trades),
  };
  const active = paper.rows.filter((r) => r.ret == null);
  const closed = paper.rows.filter((r) => r.ret != null);

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">가상매매 검증</h1>
        <p className="mt-1 text-sm text-zinc-500">
          자동매매 전에 현재 기준이 맞는지 확인합니다. 과거와 실시간 모두 같은 규칙(<code className="text-xs">lib/strategy.mts</code>)을 씁니다.
        </p>
      </div>

      <section className="rounded-xl border border-zinc-200 bg-white p-4 text-sm leading-relaxed dark:border-zinc-800 dark:bg-zinc-950">
        <div className="font-semibold">규칙</div>
        <ul className="mt-1 list-disc pl-5 text-zinc-600 dark:text-zinc-400">
          <li>진입: 종가 &gt; 20일선 &gt; 50일선 · 20일 평균 거래대금 ≥ 10억 · [국면 필터 켬] BTC 종가 ≥ {REGIME_MA_DAYS}일선 · [실시간만] 투자유의 제외</li>
          <li>이격 10%+ (가설): 국면 필터 켬 + 종가가 20일선보다 10% 이상 위일 때만 진입. 과거 검증에서 승률은 올랐지만 BTC 대비 성과는 나빠져 채택하지 않았고, 앞으로의 데이터로만 확인합니다.</li>
          <li>청산: 종가 &lt; 20일선 · 체결은 모두 신호 다음 봉 시가</li>
          <li>돌파 + 익절10/손절20: 20일 횡보(≤20%) 중 거래량 5배 셋업 → 20일 안에 박스 고가를 종가로 돌파하면 다음 시가 진입 · 진입가 대비 +10% 익절 / −20% 손절(장중 고가·저가 기준, 같은 날 둘 다면 손절) · 30일 경과 시 다음 시가 정리. 실제 장중 순서는 실시간 감시(모의)가 따로 기록합니다.</li>
          <li>박스돌파 + 익절20/손절5 (가설, 2026-11-29~): 20일 횡보(≤10%, 거래량 조건 없음) 박스 고가를 종가로 돌파하면 다음 시가 진입 · +20% 익절 / −5% 손절(장중, 같은 날 둘 다면 손절) · 30일 경과 시 다음 시가 정리. 승률은 낮고 큰 손실을 막는 방식이며, 과거 조합 탐색으로 고른 값이라 실시간 데이터로만 판정합니다.</li>
          <li>비용: 수수료 {COST.fee * 100}% + 슬리피지 {SLIP_TIERS.map((t) => `${t.label} ${t.slip * 100}%`).join(" · ")} (편도, 신호일 20일 평균 거래대금 기준, 업비트 호가 실측 기반)</li>
          <li>투입액: {krw(BASE_STAKE)}원 × 유동성 비중({ADV_WEIGHTS.map((t) => `${t.label} ${t.w * 100}%`).join(" · ")}) × 시총 비중({CAP_WEIGHTS.map((t) => `${t.label} ${t.w * 100}%`).join(" · ")}), 하루 거래대금의 {MAX_ADV_SHARE * 100}% 이하. 시총은 CoinGecko(매일 갱신)</li>
        </ul>
      </section>

      <section className="space-y-4">
        <h2 className="text-lg font-semibold">실시간 가상매매</h2>
        {!started ? (
          <p className="text-sm text-zinc-500">아직 시작 전입니다. <code>npm run collect &amp;&amp; npm run paper</code>를 실행하세요.</p>
        ) : (
          <>
            <p className="text-sm text-zinc-500">
              기준 데이터 {paper.asOf} · 통과 조건: 변형별 {PAPER_MIN_DAYS}일 이상 + 청산 {PAPER_MIN_TRADES}건 이상
            </p>
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
              {PAPER_VARIANTS.map((v) => {
                const n = live[v]?.n ?? 0;
                const ready = elapsed(v) >= PAPER_MIN_DAYS && n >= PAPER_MIN_TRADES;
                return (
                  <div key={v} className="space-y-3 rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold">{PAPER_LABEL[v]}</span>
                      <span className={`rounded px-2 py-0.5 text-xs font-medium ${ready ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400" : "bg-zinc-500/15 text-zinc-600 dark:text-zinc-400"}`}>
                        {ready ? "판정 가능" : "표본 쌓는 중"}
                      </span>
                    </div>
                    <div className="text-xs text-zinc-500">시작 {paper.startDate[v] ?? "—"} 종가 · 마지막 처리 {paper.lastSignalDate[v] ?? "—"}</div>
                    <Progress label="경과 일수" value={elapsed(v)} target={PAPER_MIN_DAYS} unit="일" />
                    <Progress label="청산 거래" value={n} target={PAPER_MIN_TRADES} unit="건" />
                    <div className="text-xs text-zinc-500">
                      보유·대기 {active.filter((r) => r.variant === v).length}건 · 승률 {pct(live[v]?.winRate)} · 기대수익 {signedPct(live[v]?.expectancy ?? null, 2)}
                    </div>
                  </div>
                );
              })}
            </div>
            <StatsTable
              columns={PAPER_VARIANTS.flatMap((v) => [
                { title: <>실시간 · {PAPER_LABEL[v]}</>, stats: live[v] },
                { title: <span className="text-zinc-400">과거 · {PAPER_LABEL[v]}</span>, stats: hist[v] },
              ])}
            />
            <h3 className="pt-2 text-sm font-semibold">보유 · 대기 중</h3>
            <PositionTable rows={active} lastClose={paper.lastClose} watch={paper.watch} />
            <h3 className="pt-2 text-sm font-semibold">청산 완료</h3>
            <PositionTable rows={closed} lastClose={paper.lastClose} watch={paper.watch} />
          </>
        )}
      </section>

      <section className="space-y-4">
        <h2 className="text-lg font-semibold">과거 가상매매</h2>
        <p className="text-sm text-zinc-500">
          {sim.from} ~ {sim.asOf} · {sim.markets}종목 · 종목당 동시 1포지션, 자금 제약 없음 (거래 단위 통계)
        </p>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {VARIANTS.map((v) => {
            const s = sim.variants[v].stats;
            const ys = sim.variants[v].byYear.filter((y) => y.stats);
            return [
              <Stat key={v + "a"} label={`승률 · ${VARIANT_LABEL[v]}`} value={pct(s?.winRate)} sub={`${s?.n.toLocaleString()}건 · 중앙값 ${signedPct(s?.median ?? null, 1)}`} />,
              <Stat
                key={v + "b"}
                label={`기대수익 · ${VARIANT_LABEL[v]}`}
                value={signedPct(s?.expectancy ?? null, 2)}
                cls={retClass(s?.expectancy ?? null)}
                sub={`상위 1% 제외 ${signedPct(s?.expectancyTrim ?? null, 2)} · 플러스 연도 ${ys.filter((y) => y.stats!.expectancy > 0).length}/${ys.length}`}
              />,
            ];
          })}
        </div>
        <StatsTable columns={VARIANTS.map((v) => ({ title: VARIANT_LABEL[v], stats: sim.variants[v].stats }))} />

        <h3 className="pt-2 text-sm font-semibold">연도별 (진입 연도 기준)</h3>
        <div className="overflow-x-auto rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
          <table className="tabular w-full text-sm">
            <thead className="border-b border-zinc-200 text-xs text-zinc-500 dark:border-zinc-800">
              <tr>
                <th className="px-4 py-2.5 text-left font-medium">연도</th>
                {VARIANTS.map((v) => (
                  <th key={v} colSpan={3} className="px-4 py-2.5 text-center font-medium">{VARIANT_LABEL[v]}<div className="font-normal">거래 · 승률 · 기대수익</div></th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sim.variants.regime.byYear.map(({ year }) => (
                <tr key={year} className="border-b border-zinc-100 last:border-0 dark:border-zinc-900">
                  <td className="px-4 py-2">{year}</td>
                  {VARIANTS.map((v) => {
                    const s = sim.variants[v].byYear.find((y) => y.year === year)?.stats ?? null;
                    return [
                      <td key={v + "n"} className="px-3 py-2 text-right">{s?.n ?? 0}</td>,
                      <td key={v + "w"} className="px-3 py-2 text-right">{pct(s?.winRate)}</td>,
                      <td key={v + "e"} className={`px-3 py-2 text-right ${retClass(s?.expectancy ?? null)}`}>{signedPct(s?.expectancy ?? null, 2)}</td>,
                    ];
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="rounded-xl border border-amber-300/60 bg-amber-50 p-4 text-sm leading-relaxed text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          <div className="font-semibold">해석 시 주의</div>
          <ul className="mt-1 list-disc pl-5">
            <li><b>승률이 낮고 소수 대박 거래에 의존합니다.</b> 중앙값은 마이너스이고, 상위 1% 거래를 빼면 기대수익이 크게 줄어듭니다. 수익은 2017·2021년 급등장에 몰려 있습니다.</li>
            <li><b>동시 진입 쏠림</b>: 시장 전체가 오를 때 수백 종목이 한꺼번에 진입합니다(예: 2026-09 약 176종목 동시 보유). 거래들이 독립적이지 않아 t값은 과대평가되며, 실제로는 자금 한도 때문에 이 거래를 모두 할 수 없습니다.</li>
            <li><b>생존편향</b>: 상장폐지 코인은 빠져 있어 결과가 부풀려집니다. 과거에는 투자유의 이력이 없어 해당 필터를 적용하지 못했습니다.</li>
            <li>2017년은 BTC {REGIME_MA_DAYS}일선 이력이 부족해 국면 필터가 동작하지 않습니다(두 방식 동일).</li>
          </ul>
        </div>
      </section>
    </div>
  );
}
