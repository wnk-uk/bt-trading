import Link from "next/link";
import { connection } from "next/server";
import { loadLeagueTrades, kstDate } from "../../../lib/leaguestats.mts";
import { getUniverse } from "../../../lib/techniques.mts";
import { Chip, krw } from "../../components/ui";
import { diffClass, pp } from "../../guide/fmt";

// 체결 기록 (2026-11-30 현행화): 매매 시작일 이후 모든 가상 투자자의 실시간 가상 체결. 최신 매수순.
const th = "px-3 py-2.5 text-right font-medium";
const td = "px-3 py-2 text-right";
const PAGE = 200;
const won = (v: number) => `${krw(Math.round(v))}원`;
const kst = (iso: string) => new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().replace("T", " ").slice(5, 16);
type SP = { r?: string; m?: string; i?: string; d?: string; p?: string };

export default async function RecordsPage({ searchParams }: { searchParams: Promise<SP> }) {
  await connection();
  const sp = await searchParams;
  const { trades, start } = loadLeagueTrades();
  const { names } = getUniverse();
  const dates = [...new Set(trades.map((t) => kstDate(t.entryAt)))].sort().reverse();
  const filtered = trades.filter((t) =>
    (!sp.r || (sp.r === "open" ? t.open : sp.r === "win" ? !t.open && t.ret > 0 : !t.open && t.ret <= 0)) &&
    (!sp.m || t.market === sp.m) && (!sp.i || t.investor === Number(sp.i)) && (!sp.d || kstDate(t.entryAt) === sp.d));
  const page = Math.max(0, Number(sp.p ?? 0) || 0);
  const shown = filtered.slice(page * PAGE, (page + 1) * PAGE);
  const href = (o: Partial<SP>) => {
    const q = new URLSearchParams(Object.entries({ ...sp, p: undefined, ...o }).filter(([, v]) => v) as [string, string][]);
    return `/stats/records${q.size ? `?${q}` : ""}`;
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[1.75rem] font-semibold tracking-tight">체결 기록</h1>
        <p className="mt-1 max-w-[75ch] text-sm text-muted-foreground">
          매매 시작일({start ?? "—"}) 이후 모든 가상 투자자가 실시간으로 체결한 거래입니다(가상 체결, 실제 돈 아님). 시각은 한국 시간. 실제 돈으로 체결된 거래는 <Link href="/history" className="underline">매매 히스토리</Link>에 있습니다.
        </p>
      </div>

      <div className="space-y-2 rounded-md border bg-card p-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="w-16 text-xs text-muted-foreground">결과</span>
          {([[undefined, "전체"], ["win", "이익"], ["loss", "손실"], ["open", "보유 중"]] as const).map(([k, l]) => <Chip key={l} size="sm" href={href({ r: k })} on={sp.r === k}>{l}</Chip>)}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="w-16 text-xs text-muted-foreground">날짜</span>
          <Chip size="sm" href={href({ d: undefined })} on={!sp.d}>전체</Chip>
          {dates.slice(0, 14).map((d) => <Chip key={d} size="sm" href={href({ d })} on={sp.d === d}>{d.slice(5)}</Chip>)}
        </div>
        {(sp.m || sp.i) && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="w-16 text-xs text-muted-foreground">필터</span>
            {sp.m && <Chip size="sm" href={href({ m: undefined })} on>{names.get(sp.m) ?? sp.m} ✕</Chip>}
            {sp.i && <Chip size="sm" href={href({ i: undefined })} on>투자자 #{sp.i} ✕</Chip>}
          </div>
        )}
      </div>

      <p className="text-sm text-muted-foreground">{filtered.length.toLocaleString()}건{filtered.length > PAGE ? ` · ${page * PAGE + 1}~${Math.min(filtered.length, (page + 1) * PAGE)}번째` : ""}. 종목·투자자를 누르면 그것만 봅니다.</p>
      {shown.length === 0 ? <p className="rounded-md border bg-card px-4 py-8 text-center text-sm text-muted-foreground">조건에 맞는 체결이 없습니다.</p> : (
        <div className="overflow-x-auto rounded-md border bg-card">
          <table className="tabular w-full text-sm">
            <thead className="border-b border-border text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2.5 text-left font-medium">산 시각 → 판 시각</th>
                <th className="px-3 py-2.5 text-left font-medium">종목 · 투자자</th>
                <th className="hidden px-3 py-2.5 text-left font-medium lg:table-cell">쓴 기법</th>
                <th className={th}>넣은 돈 → 받은 돈</th>
                <th className={th}>수익률</th>
                <th className="hidden px-3 py-2.5 text-left font-medium md:table-cell">판 이유</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((t) => (
                <tr key={t.id} className="border-b border-border/60 align-top last:border-0">
                  <td className="px-3 py-2 whitespace-nowrap">{kst(t.entryAt)} → {t.exitAt ? kst(t.exitAt) : <span className="text-info">보유 중</span>}</td>
                  <td className="px-3 py-2">
                    <Link href={href({ m: t.market })} className="hover:underline">{names.get(t.market) ?? t.market}</Link> <span className="text-xs text-muted-foreground">{t.market.replace("KRW-", "")}</span>
                    <div className="text-xs"><Link href={href({ i: String(t.investor) })} className="text-muted-foreground hover:underline">투자자 #{t.investor}</Link> · <Link href={`/trading/${t.investor}`} className="text-muted-foreground underline">상세</Link></div>
                  </td>
                  <td className="hidden px-3 py-2 text-xs text-muted-foreground lg:table-cell">{t.techName}</td>
                  <td className={td}>{won(t.stake)} → {won(t.value)}</td>
                  <td className={`${td} font-semibold ${diffClass(t.ret)}`}>{pp(t.ret, 2)}</td>
                  <td className="hidden px-3 py-2 text-xs text-muted-foreground md:table-cell">{t.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {filtered.length > PAGE && (
        <div className="flex gap-2">
          {page > 0 && <Chip size="sm" href={`${href({})}${href({}).includes("?") ? "&" : "?"}p=${page - 1}`} on={false}>← 이전</Chip>}
          {(page + 1) * PAGE < filtered.length && <Chip size="sm" href={`${href({})}${href({}).includes("?") ? "&" : "?"}p=${page + 1}`} on={false}>다음 →</Chip>}
        </div>
      )}
    </div>
  );
}
