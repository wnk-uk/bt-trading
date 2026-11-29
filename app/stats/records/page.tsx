import Link from "next/link";
import Term from "../../components/Term";
import { connection } from "next/server";
import { asTrades, getHistory, moneyStats, reasonsFor, type HistoryRow } from "../../../lib/history.mts";
import type { FlowTag } from "../../../lib/explain.mts";
import { SPLIT, STATUS_LABEL, TECHNIQUES } from "../../../lib/techniques.mts";
import { COST, SLIP_TIERS, summarize, type Stats } from "../../../lib/strategy.mts";
import { ADV_WEIGHTS, BASE_STAKE, CAP_WEIGHTS, MAX_ADV_SHARE, advTier, capTier } from "../../../lib/sizing.mts";
import { Chip, STATUS_STYLE, Stat, krw, retClass, signedPct } from "../../components/ui";

// 기법 검증 기록 (2026-11-30 매매 히스토리에서 이름 변경 — 매매 히스토리는 실제 투자 거래만): 모든 거래(실시간 가상매매 + 기법별 과거 가상매매)를 한 목록으로, 건마다 진입·청산 이유와 함께.
const PAGE = 100;
const pct = (x: number | null | undefined) => (x == null ? "—" : `${(x * 100).toFixed(1)}%`);
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

const SOURCES = { live: "실시간 가상매매", sim: "과거 가상매매" } as const;
const RESULTS = { win: "수익", loss: "손실", open: "보유·대기" } as const;
const TAG: Record<FlowTag, [string, string]> = {
  tp: ["익절", "bg-up-soft text-up"],
  sl: ["손절", "bg-down-soft text-down"],
  time: ["기간 정리", "bg-muted text-muted-foreground"],
  trend: ["20일선 이탈", "bg-warn-soft text-warn"],
  trail: ["고점 대비 하락", "bg-warn-soft text-warn"],
  open: ["보유 중", "bg-info-soft text-info"],
  pending: ["청산 대기", "bg-info-soft text-info"],
  wait: ["진입 대기", "bg-info-soft text-info"],
};

const won = (x: number) => `${x >= 0 ? "+" : "−"}${krw(Math.abs(Math.round(x)))}원`;
const man = (x: number) => (Math.abs(x) >= 10_000 ? `${(x / 10_000).toFixed(Math.abs(x) >= 1_000_000 ? 0 : 1)}만` : krw(Math.round(x)));
function MoneyStat({ label, rows }: { label: string; rows: HistoryRow[] }) {
  const m = moneyStats(rows);
  return (
    <Stat
      label={label}
      value={<span className={retClass(m.wret)}>{signedPct(m.wret, 2)}</span>}
      sub={m.n ? `총 투입 ${man(m.stake)}원 · 총 손익 ${won(m.pnl)} · 청산 ${m.n.toLocaleString()}건` : "청산 거래 없음"}
    />
  );
}

function StatLine({ label, s }: { label: string; s: Stats | null }) {
  return (
    <Stat
      label={label}
      value={<span className={retClass(s?.expectancy ?? null)}>{signedPct(s?.expectancy ?? null, 2)}</span>}
      sub={s ? `청산 ${s.n.toLocaleString()}건 · 승률 ${pct(s.winRate)} · 상위 1% 제외 ${signedPct(s.expectancyTrim, 2)} · BTC 대비 ${signedPct(s.excessVsBtc, 2)}` : "청산 거래 없음"}
    />
  );
}

export default async function HistoryPage({ searchParams }: PageProps<"/stats/records">) {
  await connection(); // node:sqlite 동기 조회 → 요청 시점 렌더링
  const sp = await searchParams;
  const { rows: all, asOf, names } = getHistory();

  const src = one(sp.src) as keyof typeof SOURCES | undefined;
  const source = src && src in SOURCES ? src : null;
  const tRaw = one(sp.t);
  const tech = TECHNIQUES.find((x) => x.key === tRaw) ?? null;
  const rRaw = one(sp.r) as keyof typeof RESULTS | undefined;
  const result = rRaw && rRaw in RESULTS ? rRaw : null;

  const mRaw = one(sp.m);
  const market = mRaw && all.some((r) => r.market === mRaw) ? mRaw : null;
  const byMarket = market ? all.filter((r) => r.market === market) : all;
  const bySource = source ? byMarket.filter((r) => r.source === source) : byMarket;
  const byTech = tech ? bySource.filter((r) => r.techniqueKey === tech.key) : bySource;
  const years = [...new Set(byTech.map((r) => r.signalDate.slice(0, 4)))].sort().reverse();
  const yRaw = one(sp.y);
  const year = yRaw && years.includes(yRaw) ? yRaw : null;
  const byYear = year ? byTech.filter((r) => r.signalDate.startsWith(year)) : byTech;
  const filtered = !result ? byYear : byYear.filter((r) => (result === "open" ? !r.closed : r.closed && (result === "win" ? r.ret! > 0 : r.ret! <= 0)));

  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const page = Math.min(pages, Math.max(1, Number(one(sp.page)) || 1));
  const shown = filtered.slice((page - 1) * PAGE, page * PAGE);
  const why = reasonsFor(shown);

  const href = (o: { m?: string | null; src?: string | null; t?: string | null; y?: string | null; r?: string | null; page?: number }) => {
    const v = { m: market, src: source, t: tech?.key ?? null, y: year, r: result, ...o };
    const q = new URLSearchParams();
    for (const k of ["m", "src", "t", "y", "r"] as const) if (v[k]) q.set(k, v[k]!);
    if (o.page && o.page > 1) q.set("page", String(o.page));
    const s = q.toString();
    return `/stats/records${s ? `?${s}` : ""}`;
  };
  const liveCount = byMarket.filter((r) => r.source === "live").length;
  const groups = [...new Set(TECHNIQUES.map((t) => t.group))];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[1.75rem] font-semibold tracking-tight">기법 검증 기록</h1>
        <p className="mt-1 text-sm text-muted-foreground">기존 매매 기법 7개의 가상매매 기록입니다(실제 돈 아님). 실제로 투자한 거래는 <Link href="/history" className="underline">매매 히스토리</Link>에 있습니다.</p>
        <p className="mt-1 text-sm text-muted-foreground">
          모든 거래를 최신 신호순으로 나열합니다. 거래마다 어떤 선(가격)에서 샀고(<Term k="entry">진입</Term>) 어떤 선에서 팔았는지(<Term k="tp">익절</Term>·<Term k="sl">손절</Term>·<Term k="exit">청산</Term>)와 산 이유를 함께 보여주고, 행을 누르면 조건별 수치·<Term k="fill">체결</Term>·비용 상세를 볼 수 있습니다. 수익률은 모두 비용(<Term k="fee">수수료</Term> + <Term k="value">거래대금</Term>별 <Term k="slippage">슬리피지</Term>) 차감 후, 기준일 {asOf}. 용어가 낯설면 <Link href="/guide/terms" className="underline">용어 사전</Link>.
        </p>
      </div>

      <div className="space-y-3 rounded-md border bg-card p-4">
        {market && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="w-14 shrink-0 text-sm font-medium text-muted-foreground">종목</span>
            <Chip href={href({ m: null })} on>{names.get(market) ?? market} <span className="text-xs opacity-70">{market.replace("KRW-", "")} ✕</span></Chip>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <span className="w-14 shrink-0 text-sm font-medium text-muted-foreground">구분</span>
          <Chip href={href({ src: null })} on={!source}>전체</Chip>
          <Chip href={href({ src: "live" })} on={source === "live"}>실시간 가상매매 <span className="tabular text-xs opacity-70">{liveCount}</span></Chip>
          <Chip href={href({ src: "sim" })} on={source === "sim"}>과거 가상매매 <span className="text-xs opacity-70">(시뮬레이션)</span></Chip>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="w-14 shrink-0 text-sm font-medium text-muted-foreground">기법</span>
          <Chip href={href({ t: null })} on={!tech}>전체</Chip>
          {groups.map((g) => (
            <span key={g} className="flex flex-wrap items-center gap-1">
              <span className="ml-1 mr-0.5 text-xs font-medium text-muted-foreground">{g}</span>
              {TECHNIQUES.filter((t) => t.group === g).map((t) => (
                <Chip key={t.key} href={href({ t: t.key })} on={tech?.key === t.key}>{t.name.split(" (")[0]}</Chip>
              ))}
            </span>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="w-14 shrink-0 text-sm font-medium text-muted-foreground">결과</span>
          <Chip href={href({ r: null })} on={!result}>전체</Chip>
          {(Object.keys(RESULTS) as (keyof typeof RESULTS)[]).map((k) => <Chip key={k} href={href({ r: k })} on={result === k}>{RESULTS[k]}</Chip>)}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="w-14 shrink-0 text-sm font-medium text-muted-foreground">연도</span>
          <Chip href={href({ y: null })} on={!year}>전체</Chip>
          {years.map((y) => <Chip key={y} href={href({ y })} on={y === year}>{y}</Chip>)}
        </div>
      </div>

      {tech && (
        <section className="space-y-3 rounded-md border bg-card p-4">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs text-muted-foreground">{tech.group}</span>
            <span className="font-semibold">{tech.name}</span>
            <span className={`rounded px-2 py-0.5 text-xs font-medium ${STATUS_STYLE[tech.status]}`}>{STATUS_LABEL[tech.status]}</span>
          </div>
          <ul className="list-disc pl-5 text-sm text-muted-foreground ">{tech.rule.map((r) => <li key={r}>{r}</li>)}</ul>
          <p className="rounded-sm bg-muted px-3 py-2 text-sm ">{tech.verdict}</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <StatLine label="과거 · 학습 2017~2022 · 거래당 기대수익" s={summarize(asTrades(all.filter((r) => r.source === "sim" && r.techniqueKey === tech.key && r.signalDate < SPLIT)))} />
            <MoneyStat label="과거 · 학습 · 투입액 가중 수익률" rows={all.filter((r) => r.source === "sim" && r.techniqueKey === tech.key && r.signalDate < SPLIT)} />
            <StatLine label="과거 · 검증 2023~ · 거래당 기대수익" s={summarize(asTrades(all.filter((r) => r.source === "sim" && r.techniqueKey === tech.key && r.signalDate >= SPLIT)))} />
            <MoneyStat label="과거 · 검증 · 투입액 가중 수익률" rows={all.filter((r) => r.source === "sim" && r.techniqueKey === tech.key && r.signalDate >= SPLIT)} />
          </div>
        </section>
      )}

      <section className="space-y-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Stat label="거래 수 (현재 필터)" value={filtered.length.toLocaleString()} sub={`청산 ${filtered.filter((r) => r.closed).length.toLocaleString()} · 보유·대기 ${filtered.filter((r) => !r.closed).length.toLocaleString()}`} />
          <StatLine label="청산 거래 · 거래당 기대수익" s={summarize(asTrades(filtered))} />
          <Stat label="승률 (청산 거래)" value={pct(summarize(asTrades(filtered))?.winRate)} sub={`평균 이익 ${signedPct(summarize(asTrades(filtered))?.avgWin ?? null, 1)} · 평균 손실 ${signedPct(summarize(asTrades(filtered))?.avgLoss ?? null, 1)}`} />
          <MoneyStat label="투입액 가중 수익률 (청산 거래)" rows={filtered} />
        </div>

        <div className="overflow-x-auto rounded-md border bg-card">
          <table className="tabular w-full text-sm">
            <thead className="border-b bg-muted/50 text-xs font-medium text-muted-foreground">
              <tr>
                <th className="px-4 py-3 text-left font-medium">신호일 · 종목</th>
                <th className="px-4 py-3 text-right font-medium" title="수수료·슬리피지 차감 순수익률 (보유 중이면 마지막 종가 평가). 아래 = 투입액 → 손익">순수익률 · 손익</th>
                <th className="px-4 py-3 text-left font-medium">진입 → 청산 (어떤 선에서, 왜)</th>
                <th className="hidden px-4 py-3 text-left font-medium lg:table-cell">체결</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r, k) => {
                const w = why[k];
                return (
                  <tr key={`${r.source}-${r.techniqueKey}-${r.market}-${r.signalDate}`} className={`border-b align-top last:border-0 hover:bg-muted/40 ${r.source === "live" ? "bg-info-soft/40" : ""}`}>
                    <td className="min-w-40 px-4 py-3">
                      <Link href={r.href} className="font-semibold hover:underline">{names.get(r.market) ?? r.market}</Link>
                      <div className="mt-0.5 text-xs whitespace-nowrap text-muted-foreground">
                        <Link href={href({ m: r.market })} className="hover:underline" title="이 종목만 보기">{r.market.replace("KRW-", "")}</Link> · {r.signalDate}
                      </div>
                      <div className="mt-1.5">
                        <span className={`inline-block rounded px-1.5 py-0.5 text-xs font-medium whitespace-nowrap ${r.source === "live" ? "bg-info-soft text-info" : "bg-muted text-muted-foreground"}`}>{r.source === "live" ? "실시간" : "과거"} · {r.label}</span>
                      </div>
                    </td>
                    <td className="w-36 px-4 py-3 text-right whitespace-nowrap">
                      <div className={`text-lg font-semibold ${retClass(r.ret)}`}>{signedPct(r.ret, 2)}</div>
                      <div className={`text-sm ${retClass(r.pnl)}`}>{r.pnl == null ? "—" : won(r.pnl)}</div>
                      <div className="mt-0.5 text-xs text-muted-foreground" title={`${advTier(r.adv).label}${r.mcap !== undefined ? ` · ${capTier(r.mcap)!.label}` : ""} · 슬리피지 ${(r.slip * 100).toFixed(1)}%`}>
                        투입 {man(r.stake)}원 · BTC <span className={retClass(r.btcRet)}>{signedPct(r.btcRet, 1)}</span>
                      </div>
                    </td>
                    <td className="min-w-[18rem] px-4 py-3">
                      {w.flow ? (
                        <div className="space-y-1 leading-relaxed">
                          <div className="flex gap-2"><span className="w-8 shrink-0 text-xs font-semibold leading-6 text-info">진입</span><span>{w.flow.entry}</span></div>
                          <div className="flex gap-2">
                            <span className="w-8 shrink-0 text-xs font-semibold leading-6 text-muted-foreground">청산</span>
                            <span><span className={`mr-1.5 rounded px-1.5 py-0.5 text-xs font-semibold ${TAG[w.flow.tag][1]}`}>{TAG[w.flow.tag][0]}</span>{w.flow.exit}</span>
                          </div>
                          {w.entry && <div className="flex gap-2 text-muted-foreground"><span className="w-8 shrink-0 text-xs font-semibold leading-6">이유</span><span className="text-sm">{w.entry}</span></div>}
                        </div>
                      ) : (
                        <span className="text-muted-foreground">{w.entry || "—"}</span>
                      )}
                    </td>
                    <td className="hidden w-44 px-4 py-3 text-xs whitespace-nowrap lg:table-cell">
                      <div><span className="text-muted-foreground">매수 </span>{r.entryDate ? <>{r.entryDate} · <b className="font-medium">{krw(r.entryPrice!)}</b></> : <span className="text-info">진입 대기</span>}</div>
                      <div className="mt-1"><span className="text-muted-foreground">매도 </span>{r.closed ? <>{r.exitDate} · <b className="font-medium">{krw(r.exitPrice!)}</b></> : r.entryDate ? <span className="text-info">보유 중</span> : "—"}</div>
                      <Link href={r.href} className="mt-2 inline-block font-medium text-info hover:underline">상세 보기</Link>
                    </td>
                  </tr>
                );
              })}
              {!shown.length && (
                <tr><td colSpan={4} className="px-4 py-10 text-center text-sm text-muted-foreground">해당 조건의 거래가 없습니다.</td></tr>
              )}
            </tbody>
          </table>
        </div>
        {pages > 1 && (
          <div className="flex items-center justify-center gap-2 text-sm">
            {page > 1 ? <Link href={href({ page: page - 1 })} className="rounded-md border bg-card px-3 py-1.5 font-medium select-none hover:bg-accent">이전</Link> : <span className="px-3 py-1.5 text-muted-foreground/40">이전</span>}
            <span className="tabular text-muted-foreground">{page} / {pages}</span>
            {page < pages ? <Link href={href({ page: page + 1 })} className="rounded-md border bg-card px-3 py-1.5 font-medium select-none hover:bg-accent">다음</Link> : <span className="px-3 py-1.5 text-muted-foreground/40">다음</span>}
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          실시간 = 매일 장 마감 후 실제로 기록한 가상매매 · 과거 = 같은 규칙을 과거 데이터에 적용한 시뮬레이션(생존종목 기준, 자금 한도 없음 → 실제로는 모두 할 수 없음).
          비용 = 수수료 {COST.fee * 100}% + 슬리피지(신호일 20일 평균 거래대금별 {SLIP_TIERS.map((t) => `${t.label} ${t.slip * 100}%`).join(" · ")}, 업비트 호가 실측 기반)를 매수·매도에 각각 적용.
          투입액 = {krw(BASE_STAKE)}원 × 유동성 비중({ADV_WEIGHTS.map((t) => `${t.label} ${t.w * 100}%`).join(" · ")}) × 시총 비중(실시간만: {CAP_WEIGHTS.map((t) => `${t.label} ${t.w * 100}%`).join(" · ")}), 하루 거래대금의 {MAX_ADV_SHARE * 100}% 이하.
          과거 시총 이력이 없어 과거 가상매매에는 시총 비중을 적용하지 않습니다. 같은 종목·같은 날이 여러 기법에 동시에 나올 수 있습니다.
        </p>
      </section>
    </div>
  );
}
