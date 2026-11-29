import Link from "next/link";
import { getScreener, LIQUIDITY_MIN_KRW, REGIME_MA_DAYS, type ScreenerRow } from "../lib/queries.mts";
import { Stat, TrendBadge, WarningBadge, eok, krw, retClass, signedPct } from "./components/ui";

const SORTS = {
  value: { label: "거래대금(20일)", key: (r: ScreenerRow) => r.avgValue20 },
  r1: { label: "1일", key: (r: ScreenerRow) => r.r1 },
  r7: { label: "7일", key: (r: ScreenerRow) => r.r7 },
  r30: { label: "30일", key: (r: ScreenerRow) => r.r30 },
} as const;
type SortKey = keyof typeof SORTS;

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function Home({ searchParams }: PageProps<"/">) {
  const sp = await searchParams;
  const rawSort = one(sp.sort);
  const sort: SortKey = rawSort && rawSort in SORTS ? (rawSort as SortKey) : "value";
  const asc = one(sp.dir) === "asc";
  const liqOnly = one(sp.liq) === "1";
  const q = (one(sp.q) ?? "").trim().toLowerCase();

  const { asOf, regime, rows } = getScreener();
  const liquidCount = rows.filter((r) => r.liquid).length;
  const upCount = rows.filter((r) => r.trend === "up").length;

  const shown = rows
    .filter((r) => !liqOnly || r.liquid)
    .filter((r) => !q || r.market.toLowerCase().includes(q) || r.korean_name.toLowerCase().includes(q) || r.english_name.toLowerCase().includes(q))
    .sort((a, b) => {
      const ka = SORTS[sort].key(a), kb = SORTS[sort].key(b);
      if (ka == null || kb == null) return ka == null ? (kb == null ? 0 : 1) : -1; // 값 없음은 항상 맨 뒤
      return (asc ? 1 : -1) * (ka - kb);
    });

  const href = (patch: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    const merged = { sort, dir: asc ? "asc" : undefined, liq: liqOnly ? "1" : undefined, q: q || undefined, ...patch };
    for (const [k, v] of Object.entries(merged)) if (v) p.set(k, v);
    const s = p.toString();
    return s ? `/?${s}` : "/";
  };
  const sortHref = (k: SortKey) => href({ sort: k, dir: k === sort && !asc ? "asc" : undefined });
  const arrow = (k: SortKey) => (k === sort ? (asc ? " ▴" : " ▾") : "");

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">업비트 원화마켓 스크리너</h1>
        <p className="mt-1 text-sm text-zinc-500">
          기준일 {asOf} (완성된 일봉, UTC 00:00 = KST 09:00 시작) · <code className="text-xs">npm run collect</code>로 갱신
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat
          label={`BTC 국면 (${REGIME_MA_DAYS}일선, 참고)`}
          value={regime ? (regime.bull ? "강세장" : "약세장") : "—"}
          cls={regime ? (regime.bull ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400") : ""}
          sub={regime ? `${krw(regime.close)} / 선 ${krw(regime.ma)} (${signedPct(regime.close / regime.ma - 1)})` : undefined}
        />
        <Stat label="종목" value={rows.length} sub="현재 상장 · 최신 봉 있음" />
        <Stat label="유동성 충족" value={liquidCount} sub={`20일 평균 거래대금 ≥ ${eok(LIQUIDITY_MIN_KRW)}`} />
        <Stat label="상승 배열 (참고)" value={upCount} sub="종가 > 20일선 > 50일선" />
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <form action="/" className="flex items-center gap-2">
          <input type="hidden" name="sort" value={sort} />
          {asc && <input type="hidden" name="dir" value="asc" />}
          {liqOnly && <input type="hidden" name="liq" value="1" />}
          <input
            name="q"
            defaultValue={q}
            placeholder="종목 검색 (BTC, 이더리움…)"
            className="w-56 rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-sm dark:border-zinc-700 dark:bg-zinc-900"
          />
        </form>
        <Link
          href={href({ liq: liqOnly ? undefined : "1" })}
          className={`rounded-lg border px-3 py-1.5 text-sm select-none ${liqOnly ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900" : "border-zinc-300 dark:border-zinc-700"}`}
        >
          유동성 충족만
        </Link>
        <span className="text-xs text-zinc-500">{shown.length}개 표시</span>
      </div>

      <div className="overflow-x-auto rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
        <table className="tabular w-full text-sm">
          <thead className="border-b border-zinc-200 text-xs text-zinc-500 dark:border-zinc-800">
            <tr>
              <th className="px-4 py-2.5 text-left font-medium">종목</th>
              <th className="px-4 py-2.5 text-right font-medium">종가</th>
              {(["r1", "r7", "r30", "value"] as SortKey[]).map((k) => (
                <th key={k} className="px-4 py-2.5 text-right font-medium">
                  <Link href={sortHref(k)} className="select-none hover:text-zinc-900 dark:hover:text-zinc-100">
                    {SORTS[k].label}
                    {arrow(k)}
                  </Link>
                </th>
              ))}
              <th className="px-4 py-2.5 text-center font-medium" title="참고용 (미검증)">추세</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.market} className={`border-b border-zinc-100 last:border-0 dark:border-zinc-900 ${r.liquid ? "" : "opacity-50"}`}>
                <td className="px-4 py-2">
                  <Link href={`/coin/${r.market}`} className="font-medium hover:underline">{r.korean_name}</Link>
                  {r.warning && <WarningBadge />}
                  <div className="text-xs text-zinc-500">{r.market.replace("KRW-", "")}</div>
                </td>
                <td className="px-4 py-2 text-right">{krw(r.close)}</td>
                <td className={`px-4 py-2 text-right ${retClass(r.r1)}`}>{signedPct(r.r1)}</td>
                <td className={`px-4 py-2 text-right ${retClass(r.r7)}`}>{signedPct(r.r7)}</td>
                <td className={`px-4 py-2 text-right ${retClass(r.r30)}`}>{signedPct(r.r30)}</td>
                <td className="px-4 py-2 text-right">{eok(r.avgValue20)}</td>
                <td className="px-4 py-2 text-center"><TrendBadge trend={r.trend} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-zinc-500">
        흐리게 표시된 종목은 유동성 하한 미달로 백테스트·매매 진입 대상에서 제외됩니다. 추세·국면 표시는 Phase 1 검증 전 참고 정보입니다.
      </p>
    </div>
  );
}
