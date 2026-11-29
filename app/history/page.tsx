import Link from "next/link";
import { connection } from "next/server";
import { getHistory, reasonsFor, type HistoryRow } from "../../lib/history.mts";
import type { FlowTag } from "../../lib/explain.mts";
import { SPLIT, STATUS_LABEL, TECHNIQUES, type TechniqueStatus } from "../../lib/techniques.mts";
import { COST, SLIP_TIERS, summarize, type Stats, type Trade } from "../../lib/strategy.mts";
import { ADV_WEIGHTS, BASE_STAKE, CAP_WEIGHTS, MAX_ADV_SHARE, advTier, capTier } from "../../lib/sizing.mts";
import { Stat, krw, retClass, signedPct } from "../components/ui";

// 매매 히스토리: 모든 거래(실시간 가상매매 + 기법별 과거 가상매매)를 한 목록으로, 건마다 진입·청산 이유와 함께.
const PAGE = 100;
const pct = (x: number | null | undefined) => (x == null ? "—" : `${(x * 100).toFixed(1)}%`);
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

const STATUS_STYLE: Record<TechniqueStatus, string> = {
  live: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  passed: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  failed: "bg-rose-500/15 text-rose-700 dark:text-rose-300",
  hypothesis: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
};
const SOURCES = { live: "실시간 가상매매", sim: "과거 가상매매" } as const;
const RESULTS = { win: "수익", loss: "손실", open: "보유·대기" } as const;
const TAG: Record<FlowTag, [string, string]> = {
  tp: ["익절", "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"],
  sl: ["손절", "bg-rose-500/15 text-rose-700 dark:text-rose-300"],
  time: ["기간 정리", "bg-zinc-500/15 text-zinc-700 dark:text-zinc-300"],
  trend: ["20일선 이탈", "bg-amber-500/15 text-amber-700 dark:text-amber-300"],
  trail: ["고점 대비 하락", "bg-amber-500/15 text-amber-700 dark:text-amber-300"],
  open: ["보유 중", "bg-sky-500/15 text-sky-700 dark:text-sky-300"],
  pending: ["청산 대기", "bg-sky-500/15 text-sky-700 dark:text-sky-300"],
  wait: ["진입 대기", "bg-sky-500/15 text-sky-700 dark:text-sky-300"],
};

/** summarize()용 형태로 (청산 완료만 통계에 들어감). */
const asTrades = (rows: HistoryRow[]): Trade[] =>
  rows
    .filter((r) => r.closed && r.ret != null)
    .map((r) => ({
      market: r.market, signalDate: r.signalDate, entryDate: r.entryDate!, entryPrice: r.entryPrice!, exitDate: r.exitDate!, exitPrice: r.exitPrice!,
      ret: r.ret!, btcRet: r.btcRet, days: (Date.parse(r.exitDate!) - Date.parse(r.entryDate!)) / 86_400_000, open: false, adv: r.adv, slip: r.slip,
    }));

/** 투입액 기준 (청산 거래): 총 투입 · 총 손익 · 금액가중 수익률. 동시 보유 자금 한도는 따지지 않음. */
function money(rows: HistoryRow[]) {
  const c = rows.filter((r) => r.closed && r.pnl != null);
  const stake = c.reduce((a, r) => a + r.stake, 0), pnl = c.reduce((a, r) => a + r.pnl!, 0);
  return { n: c.length, stake, pnl, wret: stake > 0 ? pnl / stake : null };
}
const won = (x: number) => `${x >= 0 ? "+" : "−"}${krw(Math.abs(Math.round(x)))}원`;
const man = (x: number) => (Math.abs(x) >= 10_000 ? `${(x / 10_000).toFixed(Math.abs(x) >= 1_000_000 ? 0 : 1)}만` : krw(Math.round(x)));
function MoneyStat({ label, rows }: { label: string; rows: HistoryRow[] }) {
  const m = money(rows);
  return (
    <Stat
      label={label}
      value={<span className={retClass(m.wret)}>{signedPct(m.wret, 2)}</span>}
      sub={m.n ? `총 투입 ${man(m.stake)}원 · 총 손익 ${won(m.pnl)} · 청산 ${m.n.toLocaleString()}건` : "청산 거래 없음"}
    />
  );
}

function Chip({ href, on, children }: { href: string; on: boolean; children: React.ReactNode }) {
  return (
    <Link href={href} className={`rounded-lg border px-3 py-1.5 text-sm select-none ${on ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900" : "border-zinc-300 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900"}`}>
      {children}
    </Link>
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

export default async function HistoryPage({ searchParams }: PageProps<"/history">) {
  await connection(); // node:sqlite 동기 조회 → 요청 시점 렌더링
  const sp = await searchParams;
  const { rows: all, asOf, names } = getHistory();

  const src = one(sp.src) as keyof typeof SOURCES | undefined;
  const source = src && src in SOURCES ? src : null;
  const tRaw = one(sp.t);
  const tech = TECHNIQUES.find((x) => x.key === tRaw) ?? null;
  const rRaw = one(sp.r) as keyof typeof RESULTS | undefined;
  const result = rRaw && rRaw in RESULTS ? rRaw : null;

  const bySource = source ? all.filter((r) => r.source === source) : all;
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

  const href = (o: { src?: string | null; t?: string | null; y?: string | null; r?: string | null; page?: number }) => {
    const v = { src: source, t: tech?.key ?? null, y: year, r: result, ...o };
    const q = new URLSearchParams();
    for (const k of ["src", "t", "y", "r"] as const) if (v[k]) q.set(k, v[k]!);
    if (o.page && o.page > 1) q.set("page", String(o.page));
    const s = q.toString();
    return `/history${s ? `?${s}` : ""}`;
  };
  const liveCount = all.filter((r) => r.source === "live").length;
  const groups = [...new Set(TECHNIQUES.map((t) => t.group))];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">매매 히스토리</h1>
        <p className="mt-1 text-sm text-zinc-500">
          모든 거래를 최신 신호순으로 나열합니다. 거래마다 어떤 선(가격)에 의해 진입해 어떤 선에서 익절·손절·청산했는지와 투입 이유를 함께 보여주고, 행을 누르면 조건별 수치·체결·비용 상세를 볼 수 있습니다. 수익률은 모두 비용(수수료 + 거래대금별 슬리피지) 차감 후, 기준일 {asOf}.
        </p>
      </div>

      <div className="space-y-3 rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
        <div className="flex flex-wrap items-center gap-2">
          <span className="w-12 text-xs font-semibold text-zinc-400">구분</span>
          <Chip href={href({ src: null })} on={!source}>전체</Chip>
          <Chip href={href({ src: "live" })} on={source === "live"}>실시간 가상매매 <span className="tabular text-xs opacity-70">{liveCount}</span></Chip>
          <Chip href={href({ src: "sim" })} on={source === "sim"}>과거 가상매매 <span className="text-xs opacity-70">(시뮬레이션)</span></Chip>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="w-12 text-xs font-semibold text-zinc-400">기법</span>
          <Chip href={href({ t: null })} on={!tech}>전체</Chip>
          {groups.map((g) => (
            <span key={g} className="flex flex-wrap items-center gap-1">
              <span className="ml-2 mr-1 text-xs text-zinc-400">{g}</span>
              {TECHNIQUES.filter((t) => t.group === g).map((t) => (
                <Chip key={t.key} href={href({ t: t.key })} on={tech?.key === t.key}>{t.name.split(" (")[0]}</Chip>
              ))}
            </span>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="w-12 text-xs font-semibold text-zinc-400">결과</span>
          <Chip href={href({ r: null })} on={!result}>전체</Chip>
          {(Object.keys(RESULTS) as (keyof typeof RESULTS)[]).map((k) => <Chip key={k} href={href({ r: k })} on={result === k}>{RESULTS[k]}</Chip>)}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="w-12 text-xs font-semibold text-zinc-400">연도</span>
          <Chip href={href({ y: null })} on={!year}>전체</Chip>
          {years.map((y) => <Chip key={y} href={href({ y })} on={y === year}>{y}</Chip>)}
        </div>
      </div>

      {tech && (
        <section className="space-y-3 rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs text-zinc-400">{tech.group}</span>
            <span className="font-semibold">{tech.name}</span>
            <span className={`rounded px-2 py-0.5 text-xs font-medium ${STATUS_STYLE[tech.status]}`}>{STATUS_LABEL[tech.status]}</span>
          </div>
          <ul className="list-disc pl-5 text-sm text-zinc-600 dark:text-zinc-400">{tech.rule.map((r) => <li key={r}>{r}</li>)}</ul>
          <p className="rounded-lg bg-zinc-100 px-3 py-2 text-sm dark:bg-zinc-900">{tech.verdict}</p>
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

        <div className="overflow-x-auto rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
          <table className="tabular w-full whitespace-nowrap text-sm">
            <thead className="border-b border-zinc-200 text-xs text-zinc-500 dark:border-zinc-800">
              <tr>
                <th className="px-3 py-2.5 text-left font-medium">신호일</th>
                <th className="px-3 py-2.5 text-left font-medium">종목</th>
                <th className="px-3 py-2.5 text-right font-medium" title="수수료·슬리피지 차감 순수익률 (보유 중이면 마지막 종가 평가)">순수익률</th>
                <th className="px-3 py-2.5 text-right font-medium" title="같은 보유 기간 BTC 수익률">BTC</th>
                <th className="px-3 py-2.5 text-right font-medium" title="투입액 = 100만 원 × 유동성 비중 × 시총 비중(실시간만). 손익 = 투입액 × 순수익률">투입 → 손익</th>
                <th className="px-3 py-2.5 text-left font-medium">매매 방식 (어떤 선에서 진입 → 어떤 선에서 청산)</th>
                <th className="px-3 py-2.5 text-left font-medium">투입 이유</th>
                <th className="px-3 py-2.5 text-left font-medium">진입</th>
                <th className="px-3 py-2.5 text-left font-medium">청산</th>
                <th className="px-3 py-2.5 text-left font-medium"></th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r, k) => (
                <tr key={`${r.source}-${r.techniqueKey}-${r.market}-${r.signalDate}`} className={`border-b border-zinc-100 align-top last:border-0 dark:border-zinc-900 ${r.source === "live" ? "bg-sky-500/5" : ""}`}>
                  <td className="px-3 py-2"><Link href={r.href} className="text-sky-600 hover:underline dark:text-sky-400">{r.signalDate}</Link></td>
                  <td className="px-3 py-2">
                    <Link href={`/coin/${r.market}`} className="hover:underline">{names.get(r.market) ?? r.market}</Link>
                    <div className="text-xs text-zinc-400">{r.market.replace("KRW-", "")}</div>
                  </td>
                  <td className={`px-3 py-2 text-right font-medium ${retClass(r.ret)}`}>{signedPct(r.ret, 2)}</td>
                  <td className={`px-3 py-2 text-right text-xs ${retClass(r.btcRet)}`}>{signedPct(r.btcRet, 1)}</td>
                  <td className="px-3 py-2 text-right text-xs" title={`${advTier(r.adv).label}${r.mcap !== undefined ? ` · ${capTier(r.mcap)!.label}` : ""} · 슬리피지 ${(r.slip * 100).toFixed(1)}%`}>
                    {man(r.stake)}원
                    <div className={retClass(r.pnl)}>{r.pnl == null ? "—" : won(r.pnl)}</div>
                  </td>
                  <td className="min-w-80 max-w-md px-3 py-2 text-xs whitespace-normal">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {why[k].flow && <span className={`rounded px-1.5 py-0.5 font-medium ${TAG[why[k].flow!.tag][1]}`}>{TAG[why[k].flow!.tag][0]}</span>}
                      <span className={r.source === "live" ? "font-medium text-sky-600 dark:text-sky-400" : "text-zinc-400"}>{r.source === "live" ? "실시간" : "과거"} · {r.label}</span>
                    </div>
                    {why[k].flow && (
                      <div className="mt-1 space-y-0.5">
                        <div><span className="text-zinc-400">진입</span> {why[k].flow!.entry}</div>
                        <div><span className="text-zinc-400">청산</span> {why[k].flow!.exit}</div>
                      </div>
                    )}
                  </td>
                  <td className="min-w-64 max-w-sm px-3 py-2 text-xs whitespace-normal">{why[k].entry}</td>
                  <td className="px-3 py-2 text-xs">
                    {r.entryDate ? <>{r.entryDate}<div className="text-zinc-500">{krw(r.entryPrice!)}원</div></> : <span className="text-zinc-500">진입 대기</span>}
                  </td>
                  <td className="px-3 py-2 text-xs">
                    {r.closed ? <>{r.exitDate}<div className="text-zinc-500">{krw(r.exitPrice!)}원</div></> : r.entryDate ? <span className="text-sky-600 dark:text-sky-400">보유 중</span> : "—"}
                  </td>
                  <td className="px-3 py-2"><Link href={r.href} className="text-xs text-sky-600 hover:underline dark:text-sky-400">상세 →</Link></td>
                </tr>
              ))}
              {!shown.length && (
                <tr><td colSpan={10} className="px-3 py-8 text-center text-sm text-zinc-500">해당 조건의 거래가 없습니다.</td></tr>
              )}
            </tbody>
          </table>
        </div>
        {pages > 1 && (
          <div className="flex items-center justify-center gap-2 text-sm">
            {page > 1 ? <Link href={href({ page: page - 1 })} className="rounded-lg border border-zinc-300 px-3 py-1.5 select-none dark:border-zinc-700">← 이전</Link> : <span className="px-3 py-1.5 text-zinc-300 dark:text-zinc-700">← 이전</span>}
            <span className="tabular text-zinc-500">{page} / {pages}</span>
            {page < pages ? <Link href={href({ page: page + 1 })} className="rounded-lg border border-zinc-300 px-3 py-1.5 select-none dark:border-zinc-700">다음 →</Link> : <span className="px-3 py-1.5 text-zinc-300 dark:text-zinc-700">다음 →</span>}
          </div>
        )}
        <p className="text-xs text-zinc-500">
          실시간 = 매일 장 마감 후 실제로 기록한 가상매매 · 과거 = 같은 규칙을 과거 데이터에 적용한 시뮬레이션(생존종목 기준, 자금 한도 없음 → 실제로는 모두 할 수 없음).
          비용 = 수수료 {COST.fee * 100}% + 슬리피지(신호일 20일 평균 거래대금별 {SLIP_TIERS.map((t) => `${t.label} ${t.slip * 100}%`).join(" · ")}, 업비트 호가 실측 기반)를 매수·매도에 각각 적용.
          투입액 = {krw(BASE_STAKE)}원 × 유동성 비중({ADV_WEIGHTS.map((t) => `${t.label} ${t.w * 100}%`).join(" · ")}) × 시총 비중(실시간만: {CAP_WEIGHTS.map((t) => `${t.label} ${t.w * 100}%`).join(" · ")}), 하루 거래대금의 {MAX_ADV_SHARE * 100}% 이하.
          과거 시총 이력이 없어 과거 가상매매에는 시총 비중을 적용하지 않습니다. 같은 종목·같은 날이 여러 기법에 동시에 나올 수 있습니다.
        </p>
      </section>
    </div>
  );
}
