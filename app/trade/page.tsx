import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { getPaperRow, PAPER_LABEL } from "../../lib/paper.mts";
import { getTechniqueTrades, getUniverse, PAPER_TECHNIQUE, STATUS_LABEL, TECHNIQUES } from "../../lib/techniques.mts";
import { explainTrade, type Check, type Tone } from "../../lib/explain.mts";
import { COST, grossReturn, sellFill, netReturn } from "../../lib/strategy.mts";
import CandleChart from "../components/CandleChart";
import { eok, krw, retClass, signedPct } from "../components/ui";
import { BASE_STAKE, advTier, capTier, stakeFor } from "../../lib/sizing.mts";

// 거래 1건 상세: 왜 샀나(진입 이유) · 어떻게 체결됐나(가격·비용) · 왜 팔았나(청산 이유) · 수익률.
//   /trade?id=123                      실시간 가상매매 기록
//   /trade?t=<기법>&m=<종목>&s=<신호일>   매매 히스토리의 과거 가상매매 거래

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const TONE: Record<Tone, string> = { setup: "#a855f7", signal: "var(--foreground)", entry: "var(--info)", exit: "var(--muted-foreground)", tp: "var(--up)", sl: "var(--down)", box: "#a855f7", stop: "#f59e0b" };

function Checks({ title, date, checks }: { title: string; date: string | null; checks: Check[] }) {
  return (
    <div className="rounded-md border bg-card p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-semibold">{title}</span>
        {date && <span className="tabular text-xs text-muted-foreground">{date} 종가 기준</span>}
      </div>
      {checks.length > 0 && (
        <table className="tabular mt-2 w-full text-sm">
          <tbody>
            {checks.map((c) => (
              <tr key={c.label} className="border-t border-border/60 align-top ">
                <td className="w-6 py-1.5">{c.pass == null ? <span className="text-muted-foreground">·</span> : c.pass ? <span className="text-info">✓</span> : <span className="text-warn">✗</span>}</td>
                <td className="py-1.5 pr-3 whitespace-nowrap text-muted-foreground">{c.label}</td>
                <td className="py-1.5 pr-3">{c.value}</td>
                <td className="py-1.5 text-xs text-muted-foreground">{c.rule}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function Row({ label, value, cls = "", hint }: { label: string; value: React.ReactNode; cls?: string; hint?: string }) {
  return (
    <tr className="border-t border-border/60 first:border-0 ">
      <td className="py-1.5 pr-4 text-muted-foreground">{label}{hint && <div className="text-xs text-muted-foreground">{hint}</div>}</td>
      <td className={`py-1.5 text-right whitespace-nowrap ${cls}`}>{value}</td>
    </tr>
  );
}

export default async function TradePage({ searchParams }: PageProps<"/trade">) {
  await connection(); // node:sqlite 동기 조회 → 요청 시점 렌더링
  const sp = await searchParams;
  const { u, asOf, names } = getUniverse();

  // ── 거래 1건을 공통 형태로
  let key: string, market: string, signalDate: string;
  let entryDate: string | null, entryPrice: number | null, exitDate: string | null, exitPrice: number | null, closed: boolean, btcRet: number | null;
  let slip: number, adv: number | null, mcap: number | null | undefined, stake: number; // mcap undefined = 과거 가상매매(시총 반영 안 함)
  let live: NonNullable<ReturnType<typeof getPaperRow>> | null = null;
  const id = Number(one(sp.id));
  if (id) {
    live = getPaperRow(id);
    if (!live) notFound();
    const r = live.row;
    key = PAPER_TECHNIQUE[r.variant];
    market = r.market;
    signalDate = r.signal_date;
    entryDate = r.entry_date;
    entryPrice = r.entry_price;
    closed = r.ret != null;
    exitDate = closed ? r.exit_date : null;
    const lastClose = u.series.find((x) => x.market === market)?.bars.at(-1)?.close;
    slip = r.slip!;
    adv = r.adv;
    mcap = r.mcap;
    stake = r.stake!;
    exitPrice = closed ? r.exit_price : entryPrice && lastClose ? sellFill(lastClose, slip) : null; // 보유 중: 지금 판다고 가정
    btcRet = r.btc_entry ? (closed ? (r.btc_exit ? r.btc_exit / r.btc_entry - 1 : null) : u.btcLast / r.btc_entry - 1) : null;
  } else {
    key = one(sp.t) ?? "";
    market = one(sp.m) ?? "";
    signalDate = one(sp.s) ?? "";
    const tr = getTechniqueTrades(key)?.trades.find((x) => x.market === market && x.signalDate === signalDate);
    if (!tr) notFound();
    entryDate = tr.entryDate;
    entryPrice = tr.entryPrice;
    closed = !tr.open;
    exitDate = closed ? tr.exitDate : null;
    exitPrice = tr.exitPrice;
    btcRet = tr.btcRet;
    slip = tr.slip;
    adv = tr.adv;
    mcap = undefined;
    stake = stakeFor(adv);
  }
  const t = TECHNIQUES.find((x) => x.key === key);
  const s = u.series.find((x) => x.market === market);
  const btc = u.series.find((x) => x.market === "KRW-BTC");
  if (!t || !s || !btc) notFound();

  const ex = explainTrade(t.how, s, btc, { signalDate, entryDate, exitDate, closed });
  const ret = entryPrice && exitPrice ? netReturn(entryPrice, exitPrice) : null;
  const gross = entryPrice && exitPrice ? grossReturn(entryPrice, exitPrice, slip) : null;
  const heldDays = entryDate ? Math.round((Date.parse(exitDate ?? asOf) - Date.parse(entryDate)) / 86_400_000) : null;

  const { from, to } = ex.window;
  const bars = s.bars.slice(from, to + 1);
  const at = (d: string) => bars.findIndex((b) => b.date === d);
  const marks = ex.marks.map((m) => ({ i: at(m.date), label: m.label, color: TONE[m.tone] })).filter((m) => m.i >= 0);
  const levels = ex.levels.map((l) => ({ price: l.price, label: l.label, color: TONE[l.tone] }));

  const status = !entryDate ? "진입 대기" : closed ? "청산 완료" : "보유 중";
  const backHref = live ? "/history?src=live" : `/history?t=${t.key}`;

  const timeline: { date: string; text: React.ReactNode }[] = [];
  if (ex.setup) timeline.push({ date: ex.setup.date, text: "매집 셋업 — 횡보 중 거래량 급증 (아래 진입 이유 ①)" });
  timeline.push({ date: signalDate, text: <>진입 신호 (종가 기준){live && <span className="text-muted-foreground"> · 실제 기록 {live.row.recorded_at.slice(0, 16).replace("T", " ")} UTC</span>}</> });
  if (entryDate) timeline.push({ date: entryDate, text: `매수 — 시가 ${krw(entryPrice! / (1 + slip))}원에 체결 (슬리피지 반영 ${krw(entryPrice!)}원)` });
  if (live?.watch) timeline.push({ date: live.watch.trade_at.slice(0, 10), text: `실시간 감시: ${live.watch.kind === "tp" ? "익절가" : "손절가"}에 먼저 닿음 — 체결가 ${krw(live.watch.price)}원 (${live.watch.trade_at.slice(11, 16)} UTC)` });
  if (ex.exit.date && ex.exit.date !== exitDate) timeline.push({ date: ex.exit.date, text: `청산 신호 — ${ex.exit.title}` });
  if (closed && exitDate) timeline.push({ date: exitDate, text: `매도 — ${ex.exit.title} · ${krw(exitPrice! / (1 - slip))}원 (슬리피지 반영 ${krw(exitPrice!)}원)` });
  if (!closed && entryDate) timeline.push({ date: asOf, text: `현재 보유 중 — 종가 기준 평가` });

  return (
    <div className="space-y-6">
      <div className="text-sm text-muted-foreground">
        <Link href={backHref} className="hover:underline">{live ? "매매 히스토리 · 실시간" : `매매 히스토리 · ${t.name.split(" (")[0]}`}</Link> / 거래 상세
      </div>

      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="text-xs text-muted-foreground">
            {live ? <>실시간 가상매매 #{live.row.id} · {PAPER_LABEL[live.row.variant]}</> : <>과거 가상매매 · {t.name} ({STATUS_LABEL[t.status]})</>}
          </div>
          <h1 className="text-[1.75rem] font-semibold tracking-tight">
            <Link href={`/history?m=${encodeURIComponent(market)}`} className="hover:underline" title="이 종목의 매매 히스토리">{names.get(market) ?? market}</Link>{" "}
            <span className="text-base font-normal text-muted-foreground">{market.replace("KRW-", "")}</span>
          </h1>
          <p className="mt-1 text-sm"><span className="text-muted-foreground">진입 · </span>{ex.flow.entry || "—"}</p>
          <p className="text-sm"><span className="text-muted-foreground">청산 · </span>{ex.flow.exit}</p>
          <p className="text-sm"><span className="text-muted-foreground">투입 이유 · </span>{ex.summary || "—"}</p>
        </div>
        <div className="text-right">
          <div className="text-xs text-muted-foreground">{status}{!closed && entryDate && " · 지금 판다고 가정"} · 비용 차감</div>
          <div className={`tabular text-3xl font-semibold ${retClass(ret)}`}>{signedPct(ret, 2)}</div>
          <div className="tabular text-xs text-muted-foreground">
            {heldDays != null && `${heldDays}일 보유 · `}같은 기간 BTC <span className={retClass(btcRet)}>{signedPct(btcRet, 1)}</span>
          </div>
        </div>
      </div>

      <section className="rounded-md border bg-card p-3">
        <CandleChart bars={bars} sma20={s.sma20.slice(from, to + 1)} sma50={s.sma50.slice(from, to + 1)} marks={marks} levels={levels} />
        <div className="mt-1 flex flex-wrap gap-4 px-1 text-xs text-muted-foreground">
          <span><span style={{ color: "#f59e0b" }}>━</span> 20일선</span>
          <span><span style={{ color: "#6366f1" }}>━</span> 50일선</span>
          {ex.marks.map((m) => <span key={m.label}><span style={{ color: TONE[m.tone] }}>│</span> {m.label} {m.date}</span>)}
        </div>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-4">
          <h2 className="text-lg font-semibold tracking-tight">왜 샀나</h2>
          {ex.setup && <Checks title="① 매집 셋업" date={ex.setup.date} checks={ex.setup.checks} />}
          <Checks title={ex.setup ? "② 진입 신호" : "진입 신호"} date={ex.entry.date} checks={ex.entry.checks} />
          <h2 className="pt-2 text-lg font-semibold tracking-tight">왜 팔았나</h2>
          <Checks title={ex.exit.title} date={ex.exit.date} checks={ex.exit.checks} />
        </div>

        <div className="space-y-4">
          <h2 className="text-lg font-semibold tracking-tight">체결 · 비용 · 수익률</h2>
          <div className="rounded-md border bg-card p-4">
            <table className="tabular w-full text-sm">
              <tbody>
                <Row label="매수 기준가" hint={entryDate ? `${entryDate} 시가` : "다음 날 시가"} value={entryPrice ? `${krw(entryPrice / (1 + slip))}원` : "—"} />
                <Row label={`매수 체결가 (+슬리피지 ${(slip * 100).toFixed(1)}%)`} value={entryPrice ? `${krw(entryPrice)}원` : "—"} />
                <Row label="매도 기준가" hint={closed ? exitDate! : `현재 종가 (${asOf})`} value={exitPrice ? `${krw(exitPrice / (1 - slip))}원` : "—"} />
                <Row label={`매도 체결가 (−슬리피지 ${(slip * 100).toFixed(1)}%)`} value={exitPrice && entryPrice ? `${krw(exitPrice)}원` : "—"} />
                <Row label="비용 전 수익률" hint="기준가 그대로 사고팔았다면" value={signedPct(gross, 2)} cls={retClass(gross)} />
                <Row label="비용" hint={`수수료 ${COST.fee * 100}% × 2 + 슬리피지 ${(slip * 100).toFixed(1)}% × 2`} value={signedPct(ret != null && gross != null ? ret - gross : null, 2)} cls="text-muted-foreground" />
                <Row label="순수익률" value={signedPct(ret, 2)} cls={`font-semibold ${retClass(ret)}`} />
                <Row label="슬리피지 근거" hint={`신호일 20일 평균 거래대금 ${adv != null ? eok(adv) : "—"}`} value={`편도 ${(slip * 100).toFixed(1)}%`} cls="text-muted-foreground" />
                <Row
                  label="투입액"
                  hint={`${krw(BASE_STAKE)}원 × ${advTier(adv).label} ${advTier(adv).w * 100}%${mcap !== undefined ? ` × ${capTier(mcap)!.label}${mcap ? ` (${eok(mcap)})` : ""} ${capTier(mcap)!.w * 100}%` : " (과거: 시총 반영 안 함)"}`}
                  value={`${krw(stake)}원`}
                />
                <Row label="손익" hint="투입액 × 순수익률" value={ret != null ? `${ret >= 0 ? "+" : "−"}${krw(Math.abs(Math.round(ret * stake)))}원` : "—"} cls={retClass(ret)} />
                <Row label="같은 기간 BTC" value={signedPct(btcRet, 2)} cls={retClass(btcRet)} />
                <Row label="BTC 대비" value={signedPct(ret != null && btcRet != null ? ret - btcRet : null, 2)} cls={retClass(ret != null && btcRet != null ? ret - btcRet : null)} />
              </tbody>
            </table>
          </div>

          <h2 className="pt-2 text-lg font-semibold tracking-tight">경과</h2>
          <ol className="space-y-2 rounded-md border border-border bg-card p-4 text-sm">
            {timeline.map((e, k) => (
              <li key={k} className="flex gap-3">
                <span className="tabular shrink-0 text-muted-foreground">{e.date}</span>
                <span>{e.text}</span>
              </li>
            ))}
          </ol>
        </div>
      </div>

      <p className="text-xs text-muted-foreground">
        진입·청산 이유의 수치는 가상매매가 쓰는 같은 규칙 코드로 다시 계산한 값입니다. 하루 = UTC 00:00(한국 09:00) 기준 일봉.
        {!live && " 과거 가상매매는 생존종목 기준이고, 실제로는 자금 한도 때문에 모든 거래를 동시에 할 수 없습니다."}
      </p>
    </div>
  );
}
