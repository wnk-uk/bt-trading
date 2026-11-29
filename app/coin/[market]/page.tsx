import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { getCoinDetail, LIQUIDITY_MIN_KRW, REGIME_MA_DAYS } from "../../../lib/queries.mts";
import CandleChart from "../../components/CandleChart";
import { Stat, TrendBadge, WarningBadge, eok, krw, retClass, signedPct } from "../../components/ui";

const RANGES = { "90": 90, "180": 180, "365": 365, all: Infinity } as const;
type Range = keyof typeof RANGES;

export default async function CoinPage({ params, searchParams }: PageProps<"/coin/[market]">) {
  await connection(); // node:sqlite 동기 조회 → 요청 시점 렌더링
  const { market } = await params;
  const r = (await searchParams).r;
  const range: Range = typeof r === "string" && r in RANGES ? (r as Range) : "180";

  const d = getCoinDetail(decodeURIComponent(market).toUpperCase());
  if (!d) notFound();

  const n = d.bars.length;
  const from = Math.max(0, n - RANGES[range]);
  const last = d.bars[n - 1];
  const ret = (days: number) => (n - 1 - days >= 0 ? last.close / d.bars[n - 1 - days].close - 1 : null);

  return (
    <div className="space-y-6">
      <div className="text-sm text-zinc-500">
        <Link href="/" className="hover:underline">스크리너</Link> / {d.market}
      </div>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">
            {d.korean_name} <span className="text-base font-normal text-zinc-500">{d.english_name}</span>
            {d.warning && <WarningBadge />}
          </h1>
          <div className="tabular mt-1 flex items-baseline gap-3">
            <span className="text-2xl font-semibold">{krw(last.close)}원</span>
            <span className={retClass(ret(1))}>{signedPct(ret(1), 2)}</span>
            <TrendBadge trend={d.trend} />
          </div>
          <div className="mt-1 text-xs text-zinc-500">
            {last.date} 종가 · 상장 이후 {n.toLocaleString()}봉 (첫 봉 {d.bars[0].date})
            {d.delisted_at && <span className="ml-2 text-rose-500">상장폐지 감지 {d.delisted_at}</span>}
          </div>
        </div>
        <div className="flex gap-1 text-sm">
          {(Object.keys(RANGES) as Range[]).map((k) => (
            <Link
              key={k}
              href={`/coin/${d.market}?r=${k}`}
              className={`rounded-lg px-3 py-1.5 select-none ${k === range ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900" : "text-zinc-600 hover:bg-zinc-200 dark:text-zinc-400 dark:hover:bg-zinc-800"}`}
            >
              {k === "all" ? "전체" : k === "365" ? "1년" : `${k}일`}
            </Link>
          ))}
        </div>
      </div>

      <div className="rounded-xl border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-950">
        <CandleChart bars={d.bars.slice(from)} sma20={d.sma20.slice(from)} sma50={d.sma50.slice(from)} />
        <div className="mt-2 flex gap-4 px-1 text-xs text-zinc-500">
          <span className="inline-flex items-center gap-1.5"><span className="inline-block h-0.5 w-4 bg-amber-500" />20일선</span>
          <span className="inline-flex items-center gap-1.5"><span className="inline-block h-0.5 w-4 bg-indigo-500" />50일선</span>
          <span>아래: 일 거래대금</span>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="7일 / 30일" value={<span className={retClass(ret(7))}>{signedPct(ret(7))}</span>} sub={<span className={retClass(ret(30))}>30일 {signedPct(ret(30))}</span>} />
        <Stat label="1년 고가 / 저가" value={krw(d.high365)} sub={`저가 ${krw(d.low365)}`} />
        <Stat label="역대 최고가" value={krw(d.ath.price)} sub={`${d.ath.date} · 현재 ${signedPct(last.close / d.ath.price - 1)}`} />
        <Stat
          label="20일 평균 거래대금"
          value={eok(d.avgValue20)}
          sub={d.liquid ? "유동성 충족" : `하한 ${eok(LIQUIDITY_MIN_KRW)} 미달 · 진입 제외`}
          cls={d.liquid ? "" : "text-zinc-400"}
        />
      </div>

      {d.regime && (
        <p className="text-xs text-zinc-500">
          BTC 국면 (참고, {REGIME_MA_DAYS}일선 · 미검증): {d.regime.bull ? "강세장" : "약세장 — 검증 기준 초안상 신규 진입 보류 구간"}.
          추세 배지는 종가·20일·50일 이동평균 배열이며 검증된 매매 신호가 아닙니다.
        </p>
      )}
    </div>
  );
}
