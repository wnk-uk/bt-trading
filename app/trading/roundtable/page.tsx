import Link from "next/link";
import { connection } from "next/server";
import { loadRoundTable } from "../../../lib/roundtable.mts";
import { getUniverse } from "../../../lib/techniques.mts";
import { Chip, krw } from "../../components/ui";
import { diffClass, pp } from "../../guide/fmt";

// 원형 탁자: 매일 각 투자자의 포트폴리오·현재 상황 공유 + 서로에게 남긴 피드백 (규칙으로 만든 문장, 판단에는 반영하지 않음).
const won = (v: number) => `${krw(Math.round(v))}원`;
const coin = (m: string) => m.replace("KRW-", "");

export default async function RoundTablePage({ searchParams }: { searchParams: Promise<{ d?: string; who?: string }> }) {
  await connection();
  const sp = await searchParams;
  const rt = loadRoundTable(sp.d);
  const { names } = getUniverse();
  if (!rt.date) return (
    <div className="space-y-2">
      <h1 className="text-[1.75rem] font-semibold tracking-tight">원형 탁자</h1>
      <p className="text-sm text-muted-foreground">아직 기록이 없습니다. 실시간 매매 엔진(<code>npm run live</code>)이 매일 오전 9시 마감 처리 뒤에 투자자들의 보고와 피드백을 남깁니다.</p>
    </div>
  );
  const order = [...rt.reports.entries()].sort((a, b) => b[1].ret - a[1].ret || a[0] - b[0]);
  const who = sp.who ? Number(sp.who) : null;
  const shown = who ? order.filter(([id]) => id === who) : order;
  const given = (id: number) => rt.feedback.filter((f) => f.from_id === id);
  const received = (id: number) => rt.feedback.filter((f) => f.to_id === id);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[1.75rem] font-semibold tracking-tight">원형 탁자 <span className="text-lg font-normal text-muted-foreground">· {rt.date}</span></h1>
        <p className="mt-2 max-w-[78ch] text-sm text-muted-foreground">
          매일 아침 마감 처리 뒤, 투자자 {rt.reports.size}명이 자기 계좌·보유 종목·오늘 매매를 모두에게 공유하고, 수익 1위와 자기 바로 위 순위 투자자에게 <b className="text-foreground">자기 판단 기준으로</b> 피드백을 남깁니다.
          피드백은 규칙으로 만든 문장이며, 투자자의 판단에는 반영하지 않습니다(각자 다른 판단 유지).
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">날짜</span>
        {rt.dates.slice(0, 14).map((d) => <Chip key={d} size="sm" href={`/trading/roundtable?d=${d}`} on={d === rt.date}>{d.slice(5)}</Chip>)}
        {who && <Chip size="sm" href={`/trading/roundtable?d=${rt.date}`} on={false}>전체 보기</Chip>}
      </div>

      <div className="space-y-3">
        {shown.map(([id, r], k) => (
          <article key={id} className="rounded-md border bg-card p-4">
            <header className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <span className="mr-2 text-sm text-muted-foreground">{who ? "" : `${k + 1}위`}</span>
                <Link href={`/trading/${id}`} className="font-semibold hover:underline">투자자 #{id}</Link>
                <Link href={`/trading/roundtable?d=${rt.date}&who=${id}`} className="ml-2 text-xs text-muted-foreground underline">이 투자자만</Link>
              </div>
              <div className="tabular text-sm"><b>{won(r.equity)}</b> <span className={diffClass(r.ret)}>{pp(r.ret)}</span> <span className="text-xs text-muted-foreground">현금 {won(r.cash)}</span></div>
            </header>
            <div className="mt-2 grid gap-1 text-sm sm:grid-cols-[6rem_1fr]">
              <span className="text-muted-foreground">고른 기법</span><span>{r.picks.length ? r.picks.join(" / ") : "없음 (현금)"}</span>
              <span className="text-muted-foreground">보유</span>
              <span>{r.holdings.length ? r.holdings.map((h) => <span key={h.market} className="mr-3 whitespace-nowrap">{names.get(h.market) ?? coin(h.market)} <span className={diffClass(h.ret)}>{pp(h.ret)}</span></span>) : "없음"}</span>
              {(r.bought.length > 0 || r.sold.length > 0) && <>
                <span className="text-muted-foreground">오늘 매매</span>
                <span>
                  {r.bought.map((m) => <span key={`b${m}`} className="mr-3 whitespace-nowrap text-up">매수 {names.get(m) ?? coin(m)}</span>)}
                  {r.sold.map((s) => <span key={`s${s.market}`} className="mr-3 whitespace-nowrap">매도 {names.get(s.market) ?? coin(s.market)} <span className={diffClass(s.ret)}>{pp(s.ret)}</span> <span className="text-xs text-muted-foreground">({s.reason})</span></span>)}
                </span>
              </>}
            </div>
            {(given(id).length > 0 || received(id).length > 0) && (
              <details className="mt-3 border-t pt-2 text-sm" open={!!who}>
                <summary className="cursor-pointer text-xs text-muted-foreground">피드백 · 남김 {given(id).length} · 받음 {received(id).length}</summary>
                <ul className="mt-2 space-y-1.5">
                  {given(id).map((f) => <li key={`g${f.to_id}`}><span className="text-xs text-muted-foreground">→ <Link href={`/trading/roundtable?d=${rt.date}&who=${f.to_id}`} className="hover:underline">#{f.to_id}</Link></span> {f.text}</li>)}
                  {received(id).map((f) => <li key={`r${f.from_id}`} className="text-muted-foreground"><span className="text-xs">← <Link href={`/trading/roundtable?d=${rt.date}&who=${f.from_id}`} className="hover:underline">#{f.from_id}</Link></span> {f.text}</li>)}
                </ul>
              </details>
            )}
          </article>
        ))}
      </div>
    </div>
  );
}
