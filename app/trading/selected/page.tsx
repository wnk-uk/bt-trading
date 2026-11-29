import Link from "next/link";
import { connection } from "next/server";
import { computeLeague, describeJudgment, shortTech, type Account } from "../../../lib/investors.mts";
import { listSelections, listRealTrades } from "../../../lib/real.mts";
import { getUniverse } from "../../../lib/techniques.mts";
import { krw } from "../../components/ui";
import { diffClass, pp } from "../../guide/fmt";
import { unselect } from "../actions";

const won = (v: number) => `${krw(Math.round(v))}원`;

/** 고른 날부터 이 투자자를 그대로 따라 했다면: 실시간 계좌 평가액 비율 × 맡긴 금액. */
function followed(a: Account, since: string, amount: number) {
  const base = a.curve.find((p) => p.date >= since) ?? a.curve[a.curve.length - 1];
  const last = a.curve[a.curve.length - 1];
  if (!base || !last) return null;
  const ret = last.v / base.v - 1;
  return { ret, value: amount * (1 + ret), from: base.date };
}

export default async function SelectedPage() {
  await connection();
  const sels = listSelections();
  const real = listRealTrades();
  const { rows, asOf } = computeLeague();
  const { names } = getUniverse();
  const byId = new Map(rows.map((r) => [r.inv.id, r]));
  const active = sels.filter((s) => !s.ended_at);

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-[1.75rem] font-semibold tracking-tight">선별 투자자 관리</h1>
        <p className="mt-2 max-w-[75ch] text-sm text-muted-foreground">
          <Link href="/trading" className="underline">투자자 선별</Link>에서 고른 투자자와 맡길 금액입니다. 고른 투자자의 매매를 실제 돈으로 그대로 따라 하는 것이 목표이고, 실제로 체결된 거래는 <Link href="/history" className="underline">매매 히스토리</Link>에 남습니다. 기준일 {asOf}.
        </p>
      </div>

      <div className="rounded-md border border-warn/40 bg-warn-soft px-4 py-3 text-sm">
        <b>실제 주문은 아직 연결 전입니다.</b> 지금은 고른 투자자와 금액만 기록하고, 아래 &ldquo;따라 했다면&rdquo;은 투자자의 실시간 가상 계좌로 계산한 값입니다.
        실주문은 투자자가 최종 후보 기준(실시간 28일·30건 이상 + 수익)을 통과하고 금액·비중을 정한 뒤에 연결합니다.
      </div>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold tracking-tight">선별한 투자자 {active.length}명 <span className="text-sm font-normal text-muted-foreground">· 맡길 금액 합계 {won(active.reduce((s, x) => s + x.amount, 0))}</span></h2>
        {active.length === 0 ? (
          <p className="rounded-md border bg-card px-4 py-6 text-sm text-muted-foreground">아직 고른 투자자가 없습니다. <Link href="/trading" className="underline">투자자 선별</Link>에서 투자자를 눌러 &ldquo;이 투자자 선별&rdquo;을 하세요.</p>
        ) : (
          <div className="grid gap-3 lg:grid-cols-2">
            {active.map((s) => {
              const r = byId.get(s.investor_id);
              const f = r ? followed(r.live, s.selected_at, s.amount) : null;
              const holding = r ? r.live.trades.filter((t) => !t.exitDate) : [];
              const realN = real.filter((t) => t.selection_id === s.id).length;
              return (
                <div key={s.id} className="rounded-md border bg-card p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <Link href={`/trading/${s.investor_id}`} className="font-semibold hover:underline">투자자 #{s.investor_id}</Link>
                      {r?.passed ? <span className="ml-2 rounded bg-up-soft px-1.5 py-0.5 text-xs text-up">최종 후보</span> : <span className="ml-2 rounded bg-warn-soft px-1.5 py-0.5 text-xs text-warn">검증 중</span>}
                      {r?.inv.retired && <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">{r.inv.retired} 탈락</span>}
                      <div className="mt-1 text-xs text-muted-foreground">{r ? describeJudgment(r.inv.judgment) : "투자자 정보 없음"}</div>
                      {r && <div className="mt-1 text-xs"><span className="text-muted-foreground">지금 고른 기법</span> {r.now.techs.length ? r.now.techs.map((t) => shortTech(t.tech)).join(" / ") : "없음 (현금)"}</div>}
                    </div>
                    <form action={unselect}>
                      <input type="hidden" name="selection" value={s.id} />
                      <button className="rounded-sm border px-2 py-1 text-xs text-muted-foreground hover:border-ring hover:text-foreground">선별 해제</button>
                    </form>
                  </div>
                  <dl className="tabular mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
                    <div><dt className="text-xs text-muted-foreground">맡길 금액</dt><dd className="font-semibold">{won(s.amount)}</dd></div>
                    <div><dt className="text-xs text-muted-foreground">고른 날</dt><dd>{s.selected_at}</dd></div>
                    <div><dt className="text-xs text-muted-foreground">따라 했다면</dt><dd>{f ? <><b>{won(f.value)}</b> <span className={diffClass(f.ret)}>{pp(f.ret)}</span></> : "—"}</dd></div>
                    <div><dt className="text-xs text-muted-foreground">실제 체결</dt><dd>{realN}건</dd></div>
                  </dl>
                  <div className="mt-3 border-t pt-2 text-xs text-muted-foreground">
                    지금 보유: {holding.length ? holding.map((t) => `${names.get(t.market) ?? t.market} (${pp(t.ret)})`).join(" · ") : "없음"}
                  </div>
                  {s.note && <div className="mt-1 text-xs text-muted-foreground">메모: {s.note}</div>}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {sels.some((s) => s.ended_at) && (
        <section className="space-y-2">
          <h2 className="text-lg font-semibold tracking-tight">해제한 투자자</h2>
          <ul className="space-y-1 text-sm text-muted-foreground">
            {sels.filter((s) => s.ended_at).map((s) => (
              <li key={s.id}><Link href={`/trading/${s.investor_id}`} className="hover:underline">투자자 #{s.investor_id}</Link> · {won(s.amount)} · {s.selected_at} ~ {s.ended_at}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
