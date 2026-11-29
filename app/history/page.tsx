import Link from "next/link";
import { connection } from "next/server";
import { listRealTrades } from "../../lib/real.mts";
import { getUniverse } from "../../lib/techniques.mts";
import { krw } from "../components/ui";

// 매매 히스토리 = 실제 돈으로 체결된 거래만 (2026-11-30 사용자 확정). 가상 투자자 체결은 통계 → 체결 기록.
const won = (v: number) => `${krw(Math.round(v))}원`;
const th = "px-3 py-2.5 text-right font-medium";
const td = "px-3 py-2 text-right";

export default async function HistoryPage() {
  await connection();
  const trades = listRealTrades();
  const { names } = getUniverse();
  const buy = trades.filter((t) => t.side === "buy").reduce((s, t) => s + t.amount, 0);
  const sell = trades.filter((t) => t.side === "sell").reduce((s, t) => s + t.amount, 0);
  const fee = trades.reduce((s, t) => s + t.fee, 0);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[1.75rem] font-semibold tracking-tight">매매 히스토리</h1>
        <p className="mt-1 max-w-[75ch] text-sm text-muted-foreground">
          실제 돈으로 업비트에서 체결된 거래만 보여줍니다. <Link href="/trading/selected" className="underline">선별한 투자자</Link>를 따라 주문이 나가면 여기에 쌓입니다.
          가상 투자자들의 체결은 <Link href="/stats/records" className="underline">통계 → 체결 기록</Link>에 있습니다.
        </p>
      </div>

      {trades.length === 0 ? (
        <div className="rounded-md border bg-card px-4 py-10 text-center text-sm text-muted-foreground">
          <div className="font-medium text-foreground">아직 실제로 체결된 거래가 없습니다.</div>
          <p className="mt-1">실제 주문은 선별한 투자자가 최종 후보 기준을 통과하고 금액·비중을 정한 뒤에 연결합니다.</p>
        </div>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <Card label="산 금액" value={won(buy)} />
            <Card label="판 금액" value={won(sell)} />
            <Card label="낸 수수료" value={won(fee)} />
          </div>
          <div className="overflow-x-auto rounded-md border bg-card">
            <table className="tabular w-full text-sm">
              <thead className="border-b border-border text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2.5 text-left font-medium">체결 시각</th>
                  <th className="px-3 py-2.5 text-left font-medium">종목</th>
                  <th className="px-3 py-2.5 text-left font-medium">구분</th>
                  <th className={th}>체결가</th>
                  <th className={th}>금액</th>
                  <th className={th}>수수료</th>
                  <th className="px-3 py-2.5 text-left font-medium">투자자</th>
                </tr>
              </thead>
              <tbody>
                {trades.map((t) => (
                  <tr key={t.id} className="border-b border-border/60 last:border-0">
                    <td className="px-3 py-2">{t.traded_at.replace("T", " ").slice(0, 16)}</td>
                    <td className="px-3 py-2">{names.get(t.market) ?? t.market}<div className="text-xs text-muted-foreground">{t.market.replace("KRW-", "")}</div></td>
                    <td className={`px-3 py-2 font-medium ${t.side === "buy" ? "text-up" : "text-down"}`}>{t.side === "buy" ? "매수" : "매도"}</td>
                    <td className={td}>{krw(t.price)}원</td>
                    <td className={td}>{won(t.amount)}</td>
                    <td className={td}>{won(t.fee)}</td>
                    <td className="px-3 py-2">{t.investor_id ? <Link href={`/trading/${t.investor_id}`} className="hover:underline">#{t.investor_id}</Link> : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

function Card({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border bg-card px-4 py-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-lg font-semibold">{value}</div>
    </div>
  );
}
