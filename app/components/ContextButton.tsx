"use client";
import { useRef, useState } from "react";
import type { InvestorContext } from "../../lib/context.mts";

// 투자자 context 팝업: 투자자가 판단·매매할 때 인지하는 정보 전체. 사람이 읽는 보기 + 같은 내용의 JSON(AI용).
const pct = (x: number | null | undefined, d = 1) => (x == null ? "—" : `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(d)}%`);
const won = (x: number | null | undefined) => (x == null ? "—" : `${Math.round(x).toLocaleString("ko-KR")}원`);
const cls = (x: number | null | undefined) => (x == null || Math.abs(x) < 1e-9 ? "" : x > 0 ? "text-up" : "text-down");

export default function ContextButton({ id, size = "sm" }: { id: number; size?: "sm" | "md" }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [ctx, setCtx] = useState<InvestorContext | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [json, setJson] = useState(false);
  const [copied, setCopied] = useState(false);

  const open = async () => {
    ref.current?.showModal();
    setErr(null);
    try {
      const res = await fetch(`/api/investors/${id}/context`, { cache: "no-store" });
      if (!res.ok) throw new Error((await res.json()).error ?? res.statusText);
      setCtx(await res.json());
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const copy = async () => {
    if (!ctx) return;
    await navigator.clipboard.writeText(JSON.stringify(ctx, null, 2));
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <>
      <button type="button" onClick={open} className={`rounded-sm border font-medium text-muted-foreground transition-colors hover:border-ring hover:text-foreground ${size === "sm" ? "px-1.5 py-0.5 text-xs" : "px-3 py-1.5 text-sm"}`}>
        context
      </button>
      <dialog ref={ref} onClick={(e) => e.target === ref.current && ref.current?.close()} className="m-auto w-[min(56rem,calc(100vw-2rem))] rounded-md border bg-card p-0 text-foreground shadow-xl backdrop:bg-black/40">
        <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b bg-card px-4 py-3">
          <div>
            <div className="font-semibold">투자자 #{id} context</div>
            <div className="text-xs text-muted-foreground">이 투자자가 판단·매매할 때 인지하는 정보 전체 · 사람과 AI가 같은 내용을 봅니다</div>
          </div>
          <div className="flex shrink-0 gap-2">
            <button type="button" onClick={() => setJson((v) => !v)} className="rounded-sm border px-2 py-1 text-xs hover:border-ring">{json ? "읽기 보기" : "JSON 보기"}</button>
            <button type="button" onClick={copy} disabled={!ctx} className="rounded-sm border px-2 py-1 text-xs hover:border-ring disabled:opacity-50">{copied ? "복사됨" : "JSON 복사"}</button>
            <a href={`/api/investors/${id}/context`} target="_blank" className="rounded-sm border px-2 py-1 text-xs hover:border-ring">API</a>
            <button type="button" onClick={() => ref.current?.close()} aria-label="닫기" className="rounded-sm border px-2 py-1 text-xs hover:border-ring">닫기</button>
          </div>
        </div>
        <div className="max-h-[75vh] overflow-y-auto px-4 py-4 text-sm">
          {err ? <p className="text-down">{err}</p> : !ctx ? <p className="text-muted-foreground">불러오는 중…</p> : json ? (
            <pre className="overflow-x-auto rounded-sm bg-muted/60 p-3 text-xs leading-relaxed">{JSON.stringify(ctx, null, 2)}</pre>
          ) : <View c={ctx} />}
        </div>
      </dialog>
    </>
  );
}

function Sec({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="mb-5"><h3 className="mb-1.5 font-semibold">{title}</h3>{children}</section>;
}

function View({ c }: { c: InvestorContext }) {
  return (
    <div>
      <p className="mb-4 text-xs text-muted-foreground">데이터 기준 {c.dataAsOf.kst} 봉까지 · 생성 {new Date(c.generatedAt).toLocaleString("ko-KR")} · {c.investor.generation}세대 · {c.investor.status}{c.investor.parents.length ? ` · 부모 #${c.investor.parents.join(", #")}` : ""}</p>

      <Sec title="판단 방식">
        <p>{c.judgment.summary}</p>
        <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">{Object.values(c.judgment.meaning).map((m) => <li key={m}>{m}</li>)}</ul>
      </Sec>

      <Sec title="계좌">
        <p>평가액 <b>{won(c.account.equity)}</b> <span className={cls(c.account.return)}>{pct(c.account.return)}</span> · 현금 {won(c.account.cash)} · 최대 하락 {pct(c.account.maxDrawdown)} · 끝난 거래 {c.account.closedTrades.count}건{c.account.closedTrades.count ? ` (승률 ${pct(c.account.closedTrades.winRate).replace("+", "")}, 거래당 ${pct(c.account.closedTrades.avgReturn, 2)})` : ""} · 시작 후 {c.account.daysSinceStart}일</p>
      </Sec>

      <Sec title={`보유 ${c.holdings.length}종목`}>
        {c.holdings.length === 0 ? <p className="text-muted-foreground">없음</p> : (
          <ul className="space-y-2">{c.holdings.map((h) => (
            <li key={h.market} className="rounded-sm border px-3 py-2">
              <div><b>{h.name}</b> <span className="text-xs text-muted-foreground">{h.market}</span> · {won(h.stake)} → 지금 팔면 {won(h.valueIfSoldNow)} <span className={cls(h.return)}>{pct(h.return, 2)}</span></div>
              <div className="text-xs text-muted-foreground">{h.boughtAtKst} 매수 · 기준가 {h.basePrice.toLocaleString("ko-KR")} → 현재가 {h.currentPrice?.toLocaleString("ko-KR") ?? "—"} · {h.technique}</div>
              <div className="text-xs">매도 규칙: {h.exitRule}{h.takeProfitPrice ? ` (익절가 ${h.takeProfitPrice.toLocaleString("ko-KR")} / 손절가 ${h.stopLossPrice?.toLocaleString("ko-KR")})` : ""}</div>
            </li>
          ))}</ul>
        )}
      </Sec>

      <Sec title="지금 고른 기법">
        {c.currentPicks.length === 0 ? <p className="text-muted-foreground">조건에 맞는 기법이 없어 현금으로 기다림</p> : (
          <ol className="space-y-1.5">{c.currentPicks.map((p) => (
            <li key={p.techniqueKey}>
              <b>{p.rank}. {p.name}</b> <span className="text-xs text-muted-foreground">({p.pickedAt} 고름 · 근거: {p.evidenceWhenPicked.trades.toLocaleString()}건, 승률 {pct(p.evidenceWhenPicked.winRate).replace("+", "")}, 거래당 {pct(p.evidenceWhenPicked.avgReturn, 2)})</span>
              <div className="text-xs text-muted-foreground">살 때: {p.rule.buy} · 팔 때: {p.rule.exitDetail} · {p.rule.btc}</div>
            </li>
          ))}</ol>
        )}
      </Sec>

      <Sec title="내 기준으로 본 지금의 기법 후보 (상위 10)">
        <table className="tabular w-full text-xs">
          <thead className="text-muted-foreground"><tr><th className="py-1 text-left font-medium">순위 · 기법</th><th className="text-right font-medium">거래</th><th className="text-right font-medium">승률</th><th className="text-right font-medium">거래당</th></tr></thead>
          <tbody>{c.candidatesNow.map((x) => (
            <tr key={x.techniqueKey} className="border-t border-border/60"><td className="py-1">{x.rank}. {x.name}</td><td className="text-right">{x.trades.toLocaleString()}</td><td className="text-right">{pct(x.winRate).replace("+", "")}</td><td className={`text-right ${cls(x.avgReturn)}`}>{pct(x.avgReturn, 2)}</td></tr>
          ))}</tbody>
        </table>
      </Sec>

      <Sec title={`최근 끝난 거래 ${c.recentClosedTrades.length}건`}>
        {c.recentClosedTrades.length === 0 ? <p className="text-muted-foreground">아직 없음</p> : (
          <ul className="space-y-0.5 text-xs">{c.recentClosedTrades.map((t) => <li key={`${t.market}${t.bought}`}>{t.bought} → {t.sold} · {t.name} · <span className={cls(t.return)}>{pct(t.return, 2)}</span> · {t.reason}</li>)}</ul>
        )}
      </Sec>

      {c.lineage.length > 0 && (
        <Sec title={`계보 (조상 ${c.lineage.length}명)`}>
          <ul className="space-y-0.5 text-xs">{c.lineage.map((p) => <li key={p.id} style={{ paddingLeft: `${(p.depth - 1) * 1}rem` }}>{p.depth === 1 ? "부모" : `${p.depth}대 위`} #{p.id} ({p.generation}세대, {p.status}) · 계좌 <span className={cls(p.return)}>{pct(p.return)}</span> · 끝난 거래 {p.closedTrades}건 · {p.judgment}</li>)}</ul>
        </Sec>
      )}

      <Sec title="원형 탁자">
        {!c.roundTable ? <p className="text-muted-foreground">아직 기록 없음</p> : (
          <div className="space-y-1 text-xs">
            <p className="text-muted-foreground">{c.roundTable.date}</p>
            {c.roundTable.feedbackGiven.map((f) => <p key={`g${f.to}`}>→ #{f.to}: {f.text}</p>)}
            {c.roundTable.feedbackReceived.map((f) => <p key={`r${f.from}`} className="text-muted-foreground">← #{f.from}: {f.text}</p>)}
          </div>
        )}
      </Sec>

      <Sec title="규칙">
        <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">
          <li>{c.rules.timeframe} · 매매 시작 {c.rules.tradingStart.date} · 시작 금액 {won(c.rules.capital)} · 동시 최대 {c.rules.maxHoldings}종목 · {c.rules.perPosition}</li>
          <li>{c.rules.entry}</li><li>비용: {c.rules.costs}</li><li>선발: {c.rules.selection}</li><li>최종 후보: {c.rules.finalCandidate}</li><li>{c.rules.feedback}</li>
        </ul>
      </Sec>
    </div>
  );
}
