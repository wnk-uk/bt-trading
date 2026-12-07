"use client";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { Panel, Stat } from "../components/ui";

// arena 운영 모니터 API (Spring, 127.0.0.1에만 열림). 스냅샷 형식은 arena/app/src/main/java/arena/monitor/MonitorService.java.
const ARENA = "http://127.0.0.1:8080";

type Comp = { id: string; state: string; detail: string };
type Run = { at: string; kind: string; markets: number; inserted: number; failed: string[]; seconds: number; error: string | null };
type Running = { kind: string; since: string; done: number; total: number; market: string | null; inserted: number };
type Close = { bar: string; doneAt: string; picks: number; sells: number; buys: number };
type Rank = { rank: number; agent: number; equity: number; judgment: string; open: number };
type Fill = { at: string; agent: number; market: string; side: "BUY" | "SELL"; price: number; krw: number; tech: string; reason: string | null; pnl: number | null };
type Learn = { day: string; agent: number; kind: "learn" | "keep" | "revert"; dim: string; from: string; to: string };
type RoundTable = {
  learnFrom?: string; days: number; day?: string; at?: string; reports?: number; feedback?: number; suggestions?: number;
  learned?: number; kept?: number; reverted?: number; sample?: { from: number; to: number; text: string }; learning: Learn[];
};
type League = {
  enabled: boolean; error?: string; session?: number; capital?: number; closeCount?: number; closes?: Close[];
  open?: { holdings: number; investors: number; markets: number; tpsl: number; stake: number; trail?: number };
  entries?: { pending: number; filled: number; dropped: number };
  closed?: { holdings: number; wins: number; pnl: number };
  equity?: { investors: number; best: number; worst: number; median: number; total: number; up: number; down: number };
  ranking?: Rank[]; fills?: Fill[]; roundTable?: RoundTable;
  tick?: { at: string; watched: number; exits: number; error: string | null };
};
type Snapshot = {
  now: string; startedAt: string; components: Comp[];
  collector: { enabled: boolean; next: string | null; minuteNext: string | null; running: Running[]; runs: Run[]; excluded: string[] };
  data: {
    up: boolean; error?: string; pingMs?: number; latestBar?: string | null; lagHours?: number | null; barsPerHour?: { t: string; n: number }[];
    latestMinuteBtc?: string | null; candlesBySource?: Record<string, number>; minuteRowsEstimate?: number; minuteSize?: string; markets?: number;
    sessions?: number; orders?: number; fills?: number; dbSize?: string;
  };
  ollama: { up: boolean; url: string; version?: string; error?: string; loaded?: { name: string; sizeGb: number; vramGb: number; until: string }[]; installed?: string[] };
  resources: { cpuPct: number; cores: number; ramUsedGb: number; ramTotalGb: number; heapUsedMb: number; heapMaxMb: number; threads: number;
    gpu: { name: string; utilPct: number; memUsedMb: number; memTotalMb: number; tempC: number } | null };
  league: League;
};

// 상태 → 이름·색 (bt 토큰: 정상·작업 중 = 청록, 주의 = 노랑, 중단 = 경고색, 꺼짐·대기 = 흐림)
const STATE: Record<string, [string, string]> = {
  ok: ["정상", "bg-info"], busy: ["작업 중", "bg-info animate-pulse"], wait: ["대기", "bg-muted-foreground"], warn: ["주의", "bg-warn"],
  down: ["중단", "bg-destructive"], off: ["꺼짐", "bg-muted-foreground"], planned: ["예정", "bg-muted-foreground"],
};
const NODES: Record<string, [string, string]> = {
  upbit: ["업비트 시세", "공개 시세 API · 주문 기능 없음"],
  collector: ["1시간봉 수집기", "매시 정각 10초 후 · 빈 시간 자동 보충"],
  minute: ["1분봉 수집기", "5분마다 · 처음엔 과거 1년 받기"],
  postgres: ["PostgreSQL", "시세·장부 저장 (Docker)"],
  signals: ["지표·차트 신호", "이동평균·RSI·MACD 등"],
  investors: ["투자자 204명", "JADE 에이전트 · 규칙 기반 판단 · 매시 마감 + 5초 익절/손절"],
  paper: ["가상 체결·장부", "수수료·슬리피지 포함, 중복 방지"],
  ollama: ["Ollama LLM", "투자자 판단 제안용 · 서버 1개를 모두가 공유 · RTX 2060"],
  monitor: ["모니터 API", "스냅샷 + 3초마다 실시간 전송"],
};
const FLOW: (string | string[])[] = ["upbit", ["collector", "minute"], "postgres", "signals", "investors", "paper"];
// 로컬 모델별 용도 (arena/docs/PHASE0_REPORT.md 결정). 역할이 바뀌면 여기를 고친다.
const LLM_ROLES: Record<string, [string, string]> = {
  "qwen3.5:9b": ["기본 모델", "LLM 투자자가 매시 마감 때 살지·팔지 제안을 내는 데 씀. 제안은 Java가 형식·금액·위험을 검사한 뒤에만 반영. 측정: 1건 약 2.4초, VRAM 7.7GB"],
  "qwen3.5:4b": ["예비 모델", "9b가 느리거나 VRAM이 모자랄 때 대신 씀. 약 15~20% 빠르지만 측정 40건에서 이유에 중국어가 섞인 적 1번, ‘팔기’ 제안 0번. VRAM 5.2GB"],
};

const kst = (iso: string | null | undefined, withDate = false) =>
  iso ? new Date(iso).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", hour12: false, ...(withDate ? { month: "numeric", day: "numeric" } : { second: "2-digit" }), hour: "2-digit", minute: "2-digit" }) : "—";
const num = (n: number | null | undefined) => (n == null ? "—" : Number(n).toLocaleString("ko-KR"));
const fix = (n: number | null | undefined, d = 1) => (n == null ? "—" : Number(n).toFixed(d));
const tone = (x: number | null | undefined) => (x == null || x === 0 ? "" : x > 0 ? "text-up" : "text-down");
const pctOf = (v: number | undefined, base: number) => (v == null ? null : (v / base - 1) * 100);
const signed = (p: number | null, d = 2) => (p == null ? "—" : `${p > 0 ? "+" : ""}${p.toFixed(d)}%`);
const won = (n: number | null | undefined) => (n == null ? "—" : `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.round(Math.abs(n)).toLocaleString("ko-KR")}원`);
// bt 판단 방식 키 "metric=mean|window=90|…" → 짧은 설명
const judg = (key: string) => {
  const j = Object.fromEntries(key.split("|").map((x) => x.split("=")));
  return `${j.metric} · ${j.window}일 · 매도 ${j.exit} · 기법 ${j.topK}개 · 최대 ${j.slots}종목`;
};

export default function Monitor() {
  const [s, setS] = useState<Snapshot | null>(null);
  const [conn, setConn] = useState<"wait" | "ok" | "lost">("wait");
  const [now, setNow] = useState<number | null>(null); // 브라우저에서만 (서버 시각으로 그리면 hydration 불일치)

  useEffect(() => {
    const es = new EventSource(`${ARENA}/api/monitor/stream`);
    const tick = () => setNow(Date.now());
    es.addEventListener("snapshot", (e) => { setConn("ok"); setS(JSON.parse((e as MessageEvent).data)); tick(); });
    es.onerror = () => setConn("lost"); // EventSource가 알아서 다시 연결
    const t = setInterval(tick, 1000);
    return () => { es.close(); clearInterval(t); };
  }, []);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="inline-flex items-center gap-1.5 rounded-sm border bg-card px-2.5 py-1">
          <span className={cn("size-2 rounded-full", conn === "ok" ? "bg-info" : conn === "lost" ? "bg-destructive" : "bg-muted-foreground")} />
          {conn === "ok" ? "실시간 연결됨" : conn === "lost" ? "arena에 연결 안 됨 — 다시 연결 중" : "연결 중…"}
        </span>
        {now != null && <span className="tabular rounded-sm border bg-card px-2.5 py-1">{new Date(now).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", hour12: false, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" })} KST</span>}
        {s && <span className="text-muted-foreground">arena {kst(s.startedAt, true)}부터 실행 중</span>}
      </div>

      {!s || now == null ? (
        <p className="rounded-md border bg-card px-4 py-8 text-center text-sm text-muted-foreground">
          {conn === "lost" ? <>arena가 꺼져 있거나 이 PC가 아닙니다. arena는 <code>arena/app</code>에서 <code>./gradlew bootRun</code>으로 켭니다.</> : "arena에서 첫 상태를 받는 중…"}
        </p>
      ) : (
        <>
          <Architecture s={s} />
          <Kpis s={s} now={now} />
          <LeaguePanel l={s.league} />
          <div className="grid gap-6 lg:grid-cols-5">
            <Panel title="시간별 저장된 봉" desc="최근 48시간 · 정상이면 매시 약 290종목" className="min-w-0 lg:col-span-3"><Bars rows={s.data.barsPerHour ?? []} now={now} /></Panel>
            <Panel title="컴퓨터 자원" className="min-w-0 lg:col-span-2"><Resources r={s.resources} /></Panel>
          </div>
          <div className="grid gap-6 lg:grid-cols-5">
            <Panel title="1시간봉 수집 기록" desc="arena가 켜진 뒤부터 (1분봉은 위 카드)" className="min-w-0 lg:col-span-3"><Runs runs={s.collector.runs.filter((r) => r.kind !== "minute")} /></Panel>
            <div className="min-w-0 space-y-6 lg:col-span-2">
              <Panel title="로컬 LLM (Ollama)"><Llm o={s.ollama} /></Panel>
              <Panel title="저장 데이터"><Data d={s.data} /></Panel>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function Node({ c }: { c: Comp | undefined }) {
  if (!c) return null;
  const [name, tech] = NODES[c.id] ?? [c.id, ""];
  const [label, dot] = STATE[c.state] ?? [c.state, "bg-muted-foreground"];
  return (
    <div className={cn("flex-1 rounded-md border bg-card px-3 py-2.5", c.state === "planned" && "border-dashed opacity-75")}>
      <div className="text-sm font-semibold">{name}</div>
      <div className="text-xs text-muted-foreground">{tech}</div>
      <div className="mt-1.5 flex items-center gap-1.5 text-xs font-medium"><span className={cn("size-2 rounded-full", dot)} />{label}</div>
      <div className="mt-0.5 text-xs break-words text-muted-foreground">{c.detail}</div>
    </div>
  );
}

function Architecture({ s }: { s: Snapshot }) {
  const by = Object.fromEntries(s.components.map((c) => [c.id, c]));
  return (
    <Panel title="구조" desc="왼쪽에서 오른쪽으로 데이터가 흐릅니다. 점선 칸은 아직 만들지 않은 부분.">
      <div className="space-y-3 p-4">
        <div className="flex flex-col items-stretch gap-1.5 lg:flex-row">
          {FLOW.map((id, k) => (
            <div key={k} className="flex flex-1 flex-col items-stretch gap-1.5 lg:flex-row">
              {k > 0 && <span aria-hidden className="self-center text-muted-foreground lg:px-0.5"><span className="lg:hidden">↓</span><span className="hidden lg:inline">→</span></span>}
              {Array.isArray(id) ? <div className="flex flex-1 flex-col gap-1.5">{id.map((x) => <Node key={x} c={by[x]} />)}</div> : <Node c={by[id]} />}
            </div>
          ))}
        </div>
        <div className="flex flex-col gap-1.5 sm:flex-row sm:items-stretch">
          <span className="self-start text-xs text-muted-foreground sm:w-24 sm:self-center">함께 쓰는 서비스</span>
          <Node c={by.ollama} /><Node c={by.monitor} />
        </div>
      </div>
    </Panel>
  );
}

function Kpis({ s, now }: { s: Snapshot; now: number }) {
  const c = s.collector, d = s.data, src = d.candlesBySource ?? {};
  const lastRun = c.runs.find((r) => r.kind === "hourly");
  const minRun = c.running.find((r) => r.kind === "minute");
  const minLast = c.runs.find((r) => r.kind === "minute");
  const left = c.next ? Math.max(0, Math.round((new Date(c.next).getTime() - now) / 1000)) : null;
  const countdown = !c.enabled ? "꺼짐" : c.running.some((r) => r.kind === "hourly") ? "수집 중" : left == null ? "—" : `${Math.floor(left / 60)}분 ${String(left % 60).padStart(2, "0")}초`;
  return (
    <section className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
      <Stat label="다음 수집" value={countdown} sub={c.enabled ? `${kst(c.next)} 예정` : "수집기 꺼짐"} />
      <Stat label="최근 수집" value={lastRun ? `${num(lastRun.inserted)}봉` : "—"} sub={lastRun ? `${kst(lastRun.at)} · ${lastRun.markets}종목 · 실패 ${lastRun.failed.length} · ${fix(lastRun.seconds, 0)}초` : "기록 없음"} />
      <Stat label="최신 봉" value={d.latestBar ? kst(d.latestBar, true) : "—"} sub={d.lagHours == null ? "" : d.lagHours === 0 ? "밀린 시간 없음" : `${d.lagHours}시간 밀림`} cls={d.lagHours ? "text-warn" : ""} />
      <Stat label="수집 중인 종목" value={num(d.markets)} sub={`스테이블코인 ${c.excluded.length}개 제외`} />
      {minRun
        ? <Stat label="1분봉 (과거 받는 중)" value={`${minRun.done} / ${minRun.total || "—"}`} sub={`지금 ${minRun.market ?? "—"} · ${num(minRun.inserted)}봉 저장`} />
        : <Stat label="1분봉 최신" value={d.latestMinuteBtc ? kst(d.latestMinuteBtc, true) : "—"} sub={minLast ? `최근 ${kst(minLast.at)} · ${num(minLast.inserted)}봉 · 실패 ${minLast.failed.length} · ${fix(minLast.seconds, 0)}초` : c.enabled ? `첫 수집 ${kst(c.minuteNext)}` : "수집기 꺼짐"} />}
      <Stat label="저장된 1분봉" value={`약 ${num(d.minuteRowsEstimate)}`} sub={`${d.minuteSize ?? "—"} · 추정치(정확히 세면 무거움)`} />
      <Stat label="저장된 1시간봉" value={num(Object.values(src).reduce((a, b) => a + b, 0))} sub={`업비트 직접 ${num(src["upbit-rest"])} · bt에서 가져옴 ${num(src["bt-import"])}`} />
    </section>
  );
}

const th = "px-3 py-2 text-right font-medium";
const td = "px-3 py-1.5 text-right";

function LeaguePanel({ l }: { l: League }) {
  const desc = "투자자 204명이 실제 시세로 가상매매(실제 주문 없음). 매시 마감 때 사고팔고, 그사이 5초마다 익절·손절 확인. bt 리그(트레이딩 메뉴)와 따로 도는 arena 리그입니다.";
  if (!l.session || !l.closes?.length)
    return <Panel title="투자자 리그 (arena)" desc={desc}><p className="px-4 py-6 text-sm text-muted-foreground">{!l.enabled ? "꺼짐 — arena를 --arena.investors.enabled=true 로 켜면 시작합니다." : "첫 마감 대기 — 다음 정시 수집 직후 처음 사고팝니다."}</p></Panel>;
  const cap = l.capital ?? 1_000_000, e = l.equity, o = l.open, c = l.closed, t = l.tick, last = l.closes[0];
  const n = e?.investors ?? 0;
  return (
    <Panel title="투자자 리그 (arena)" desc={desc}>
      <div className="space-y-6 p-4">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="마지막 마감" value={`${kst(last.bar, true)} 봉`} sub={`${kst(last.doneAt)} 처리 · 매수 ${last.buys} · 매도 ${last.sells} · 누적 ${num(l.closeCount)}회`} />
          <Stat label="전체 수익률" value={signed(pctOf(e?.total, cap * n))} cls={tone(pctOf(e?.total, cap * n))} sub={`오름 ${num(e?.up)} · 내림 ${num(e?.down)} · 그대로 ${num(n - (e?.up ?? 0) - (e?.down ?? 0))}명 (마지막 마감 기준)`} />
          <Stat label="최고 / 최저" value={<><span className={tone(pctOf(e?.best, cap))}>{signed(pctOf(e?.best, cap))}</span> <span className="text-base text-muted-foreground">/</span> <span className={tone(pctOf(e?.worst, cap))}>{signed(pctOf(e?.worst, cap))}</span></>} sub={`중간값 ${signed(pctOf(e?.median, cap))} · 원금 ${num(cap)}원씩`} />
          <Stat label="보유 중" value={`${num(o?.holdings)}건`} sub={`투자자 ${num(o?.investors)}명 · ${num(o?.markets)}종목 · 익절/손절 감시 ${num(o?.tpsl)}건 · 이익 지키기 ${num(o?.trail)}건`} />
          <Stat label="실현 손익" value={won(c?.pnl)} cls={tone(c?.pnl)} sub={`판 것 ${num(c?.holdings)}건 · 이익 ${num(c?.wins)}건${c?.holdings ? ` (${fix((c.wins / c.holdings) * 100, 0)}%)` : ""}`} />
          <Stat label="마지막 가격 확인" value={!l.enabled ? "꺼짐" : !t ? "대기" : t.error ? "실패" : kst(t.at)} cls={t?.error ? "text-destructive" : ""}
            sub={!t ? "" : t.error ? t.error : `감시 ${t.watched}종목 · 이번 실행에서 가격으로 판 것 ${num(t.exits)}건`} />
          <Stat label="눌림·돌파 매수" value={`대기 ${num(l.entries?.pending)}건`} sub={`24시간 체결 ${num(l.entries?.filled)}건 · 가격 안 와서 취소 ${num(l.entries?.dropped)}건`} />
        </div>

        <div className="grid gap-6 lg:grid-cols-2">
          <section className="min-w-0 space-y-2">
            <h3 className="text-sm font-semibold">순위 <span className="font-normal text-muted-foreground">상위 5 · 하위 3</span></h3>
            <table className="tabular w-full text-sm">
              <thead className="border-b text-xs text-muted-foreground"><tr>
                <th className={th}>순위</th><th className="px-3 py-2 text-left font-medium">투자자 · 판단 방식</th>
                <th className={cn(th, "hidden sm:table-cell")}>보유</th><th className={cn(th, "hidden sm:table-cell")}>평가액</th><th className={th}>수익률</th>
              </tr></thead>
              <tbody>{(l.ranking ?? []).map((r) => (
                <tr key={r.rank} className="border-b last:border-0">
                  <td className={td}>{r.rank}</td>
                  <td className="px-3 py-1.5" title={r.judgment}><span className="font-medium">#{r.agent}</span> <span className="text-xs text-muted-foreground">{judg(r.judgment)}</span></td>
                  <td className={cn(td, "hidden sm:table-cell")}>{r.open}</td>
                  <td className={cn(td, "hidden sm:table-cell")}>{num(Math.round(r.equity))}</td>
                  <td className={cn(td, tone(pctOf(r.equity, cap)))}>{signed(pctOf(r.equity, cap))}</td>
                </tr>))}</tbody>
            </table>
          </section>
          <section className="min-w-0 space-y-2">
            <h3 className="text-sm font-semibold">매시 마감</h3>
            <table className="tabular w-full text-sm">
              <thead className="border-b text-xs text-muted-foreground"><tr>
                <th className="px-3 py-2 text-left font-medium">봉</th><th className="px-3 py-2 text-left font-medium">처리</th>
                <th className={th}>기법 고름</th><th className={th}>매도</th><th className={th}>매수</th>
              </tr></thead>
              <tbody>{l.closes.map((x) => (
                <tr key={x.bar} className="border-b last:border-0">
                  <td className="px-3 py-1.5 whitespace-nowrap">{kst(x.bar, true)}</td><td className="px-3 py-1.5 whitespace-nowrap">{kst(x.doneAt)}</td>
                  <td className={td}>{x.picks}</td><td className={td}>{x.sells}</td><td className={td}>{x.buys}</td>
                </tr>))}</tbody>
            </table>
          </section>
        </div>

        <section className="space-y-2">
          <h3 className="text-sm font-semibold">최근 체결</h3>
          <table className="tabular w-full text-sm">
            <thead className="border-b text-xs text-muted-foreground"><tr>
              <th className="px-2 py-2 text-left font-medium sm:px-3">시각</th><th className="hidden px-3 py-2 text-left font-medium sm:table-cell">투자자</th>
              <th className="px-2 py-2 text-left font-medium sm:px-3">종목</th><th className="hidden px-3 py-2 text-left font-medium sm:table-cell">구분</th>
              <th className={cn(th, "hidden md:table-cell")}>가격</th><th className={cn(th, "hidden md:table-cell")}>금액</th>
              <th className="px-2 py-2 text-left font-medium sm:px-3">이유</th><th className="px-2 py-2 text-right font-medium sm:px-3">손익</th>
            </tr></thead>
            <tbody>{(l.fills ?? []).map((f, k) => (
              <tr key={k} className="border-b last:border-0">
                <td className="px-2 py-1.5 whitespace-nowrap sm:px-3" title={kst(f.at, true)}><span className="hidden sm:inline">{kst(f.at, true)}</span><span className="sm:hidden">{kst(f.at).slice(0, 5)}</span></td>
                <td className="hidden px-3 py-1.5 sm:table-cell">#{f.agent}</td>
                <td className="px-2 py-1.5 sm:px-3">{f.market.replace("KRW-", "")}<div className={cn("text-xs sm:hidden", f.side === "BUY" ? "text-up" : "text-down")}>{f.side === "BUY" ? "매수" : "매도"}</div></td>
                <td className={cn("hidden px-3 py-1.5 whitespace-nowrap sm:table-cell", f.side === "BUY" ? "text-up" : "text-down")}>{f.side === "BUY" ? "매수" : "매도"}</td>
                <td className={cn(td, "hidden md:table-cell")}>{num(f.price)}</td>
                <td className={cn(td, "hidden md:table-cell")}>{num(Math.round(f.krw))}</td>
                <td className="px-2 py-1.5 text-xs [overflow-wrap:anywhere] text-muted-foreground sm:px-3">{f.side === "BUY" ? `신호: ${f.tech}` : f.reason ?? "상장폐지 정리"}</td>
                <td className={cn("px-2 py-1.5 text-right whitespace-nowrap sm:px-3", tone(f.pnl))}>{f.pnl == null ? "" : won(f.pnl)}</td>
              </tr>))}</tbody>
          </table>
          <p className="text-xs text-muted-foreground">평가액은 마감 때마다 기록(현금 + 보유분 × 그 시각 가격 − 수수료). 마감 사이의 값은 다음 마감에 반영됩니다.</p>
        </section>

        {l.roundTable && <RoundTablePart r={l.roundTable} />}
      </div>
    </Panel>
  );
}

const KIND: Record<Learn["kind"], [string, string]> = { learn: ["학습", "text-info"], keep: ["유지", "text-muted-foreground"], revert: ["되돌림", "text-warn"] };

// 원형 탁자 (2026-12-06): 하루 한 번(09시 마감) 앞선 투자자가 뒤 투자자에게 피드백 + 제안, 같은 제안이 3일 이상 쌓이면 판단 1가지를 바꿈(학습).
function RoundTablePart({ r }: { r: RoundTable }) {
  return (
    <section className="space-y-3">
      <h3 className="text-sm font-semibold">원형 탁자 · 학습</h3>
      <p className="max-w-[75ch] text-xs text-muted-foreground">
        매일 09시 마감 뒤, 투자자마다 1위와 바로 위 순위 투자자에게서 피드백을 받습니다(계좌·거래·보유·오늘 매매·기법 평가·판단 차이·제안).
        같은 제안을 3일 이상 받고 리그 전체 수익으로도 0.5%p 이상 앞서면 판단 1가지를 바꾸고, 7일 뒤 리그 중간값보다 나빠졌으면 되돌립니다.
      </p>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="마지막 원형 탁자" value={r.day ? kst(r.at, true) : "아직 없음"} sub={r.day ? `누적 ${num(r.days)}일 · 보고 ${num(r.reports)}명` : "다음 09시 마감(또는 재시작 뒤 첫 마감) 때"} />
        <Stat label="피드백" value={r.day ? `${num(r.feedback)}건` : "—"} sub={r.day ? `제안 있는 것 ${num(r.suggestions)}건` : ""} />
        <Stat label="오늘 학습" value={r.day ? `${num(r.learned)}명` : "—"} cls={r.learned ? "text-info" : ""} sub={r.day ? `유지 ${num(r.kept)} · 되돌림 ${num(r.reverted)}` : ""} />
        <Stat label="학습 시작" value={r.learnFrom ? kst(r.learnFrom, true) : "—"} sub="투자자별 시작(또는 마지막 변경) 7일 뒤부터" />
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="min-w-0 space-y-2">
          <h4 className="text-xs font-medium text-muted-foreground">피드백 예시 — 1위 #{r.sample?.from ?? "?"} → 2위 #{r.sample?.to ?? "?"}</h4>
          {r.sample
            ? <ul className="space-y-1.5 rounded-md border bg-muted/30 p-3 text-sm">{r.sample.text.split("\n").map((t, k) => <li key={k} className="[overflow-wrap:anywhere]">{t}</li>)}</ul>
            : <p className="text-sm text-muted-foreground">첫 원형 탁자 전입니다.</p>}
        </div>
        <div className="min-w-0 space-y-2">
          <h4 className="text-xs font-medium text-muted-foreground">최근 판단 변경</h4>
          {r.learning.length
            ? <table className="tabular w-full text-sm">
                <thead className="border-b text-xs text-muted-foreground"><tr>
                  <th className="px-2 py-2 text-left font-medium">날짜</th><th className="px-2 py-2 text-left font-medium">투자자</th>
                  <th className="px-2 py-2 text-left font-medium">구분</th><th className="px-2 py-2 text-left font-medium">바꾼 판단</th>
                </tr></thead>
                <tbody>{r.learning.map((x, k) => (
                  <tr key={k} className="border-b last:border-0">
                    <td className="px-2 py-1.5 whitespace-nowrap">{x.day.slice(5)}</td><td className="px-2 py-1.5">#{x.agent}</td>
                    <td className={cn("px-2 py-1.5 whitespace-nowrap", KIND[x.kind][1])}>{KIND[x.kind][0]}</td>
                    <td className="px-2 py-1.5 [overflow-wrap:anywhere]">{x.dim}: {x.kind === "keep" ? x.to : `${x.from} → ${x.to}`}</td>
                  </tr>))}</tbody>
              </table>
            : <p className="text-sm text-muted-foreground">아직 바꾼 투자자가 없습니다{r.learnFrom ? ` — ${kst(r.learnFrom, true)} 이후부터 가능` : ""}.</p>}
        </div>
      </div>
    </section>
  );
}

function Bars({ rows, now }: { rows: { t: string; n: number }[]; now: number }) {
  // 축 글씨는 SVG 밖 HTML로 (좁은 화면에서 SVG가 줄어도 12px 유지)
  const W = 480, H = 140, n = 48;
  const max = Math.max(300, ...rows.map((r) => r.n));
  const bw = W / n;
  const map = Object.fromEntries(rows.map((r) => [r.t, r.n]));
  const start = new Date(now); start.setUTCMinutes(0, 0, 0); start.setUTCHours(start.getUTCHours() - 48);
  const hours = Array.from({ length: n }, (_, i) => new Date(start.getTime() + i * 3600e3));
  const y290 = H - (290 / max) * (H - 6);
  return (
    <div className="p-4">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-36 w-full" role="img" aria-label="시간별 저장된 봉 수">
        <line x1={0} x2={W} y1={y290} y2={y290} stroke="var(--muted-foreground)" strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
        {hours.map((t, i) => {
          const key = t.toISOString().replace(".000Z", "Z"), v = map[key] ?? 0, h = (v / max) * (H - 6);
          return (
            <rect key={key} x={i * bw + 0.75} y={H - Math.max(h, v === 0 ? 3 : 0)} width={bw - 1.5} height={Math.max(h, v === 0 ? 3 : 0)}
              fill={v === 0 ? "var(--destructive)" : v < 250 ? "var(--warn)" : "var(--info)"}><title>{`${kst(key, true)} · ${v}종목`}</title></rect>
          );
        })}
      </svg>
      <div className="relative mt-1 h-4 text-xs text-muted-foreground">
        {hours.map((t, i) => {
          const kh = (t.getUTCHours() + 9) % 24;
          return kh % 12 === 0 ? <span key={i} className="absolute -translate-x-1/2" style={{ left: `${((i + 0.5) / n) * 100}%` }}>{kh}시</span> : null;
        })}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">점선 = 290종목. 마지막 칸(진행 중인 봉)은 다음 정각에 채워집니다. 막대가 빨갛게 비면 그 시간이 저장되지 않은 것.</p>
    </div>
  );
}

function Meter({ label, used, total, unit, pct }: { label: string; used?: number; total?: number; unit?: string; pct?: number }) {
  const p = pct ?? (total ? ((used ?? 0) / total) * 100 : 0);
  return (
    <div>
      <div className="flex justify-between gap-2 text-sm"><span>{label}</span><span className="tabular text-muted-foreground">{total != null ? `${fix(used)} / ${fix(total)} ${unit}` : `${fix(p, 0)}%`}</span></div>
      <div className="mt-1 h-2 overflow-hidden rounded-sm bg-muted"><div className={cn("h-full rounded-sm transition-[width]", p > 90 ? "bg-destructive" : p > 75 ? "bg-warn" : "bg-info")} style={{ width: `${Math.min(100, p)}%` }} /></div>
    </div>
  );
}

function Resources({ r }: { r: Snapshot["resources"] }) {
  const g = r.gpu;
  return (
    <div className="space-y-3 p-4">
      <Meter label={`CPU (${r.cores}스레드)`} pct={r.cpuPct} />
      <Meter label="메모리" used={r.ramUsedGb} total={r.ramTotalGb} unit="GB" />
      {g ? <>
        <Meter label={`GPU 사용률 · ${g.name} · ${fix(g.tempC, 0)}°C`} pct={g.utilPct} />
        <Meter label="GPU 메모리 (VRAM)" used={g.memUsedMb / 1024} total={g.memTotalMb / 1024} unit="GB" />
      </> : <p className="text-xs text-muted-foreground">GPU 정보 없음</p>}
      <Meter label="Java 힙" used={r.heapUsedMb} total={r.heapMaxMb} unit="MB" />
      <p className="text-xs text-muted-foreground">Java 스레드 {r.threads}개</p>
    </div>
  );
}

function Runs({ runs }: { runs: Run[] }) {
  if (!runs.length) return <p className="px-4 py-6 text-sm text-muted-foreground">아직 기록 없음</p>;
  return (
    <div className="p-4">
      <table className="tabular w-full text-sm">
        <thead className="border-b text-xs text-muted-foreground"><tr>
          <th className="px-3 py-2 text-left font-medium">시각</th><th className="px-3 py-2 text-left font-medium">종류</th>
          <th className={cn(th, "hidden sm:table-cell")}>종목</th><th className={th}>저장</th><th className={th}>실패</th><th className={th}>걸린 시간</th>
        </tr></thead>
        <tbody>{runs.slice(0, 12).map((r, k) => (
          <tr key={k} className="border-b last:border-0">
            <td className="px-3 py-1.5 whitespace-nowrap">{kst(r.at, true)}</td>
            <td className="px-3 py-1.5">{r.kind === "gap" ? "빈 시간 보충" : "정시 수집"}</td>
            <td className={cn(td, "hidden sm:table-cell")}>{r.markets}</td>
            <td className={td}>{num(r.inserted)}</td>
            <td className={cn(td, (r.failed.length || r.error) && "text-destructive")} title={r.error ?? r.failed.join(", ")}>{r.error ? "오류" : r.failed.length}</td>
            <td className={td}>{fix(r.seconds, 0)}초</td>
          </tr>))}</tbody>
      </table>
    </div>
  );
}

function Llm({ o }: { o: Snapshot["ollama"] }) {
  if (!o.up) return <p className="p-4 text-sm"><span className="text-destructive">● 연결 안 됨</span> <span className="text-xs text-muted-foreground">{o.url} · arena/scripts/ollama.bat 으로 켭니다</span></p>;
  const loaded = new Set((o.loaded ?? []).map((m) => m.name));
  return (
    <div className="space-y-3 p-4">
      <p className="text-sm"><span className="text-info">● 실행 중</span> <span className="text-xs text-muted-foreground">v{o.version} · {o.url}</span></p>
      <p className="text-xs text-muted-foreground">아직 LLM을 부르는 곳은 없음 — 지금 투자자 판단은 규칙 코드(JADE 에이전트). LLM 투자자 단계(Phase 2)에서 사용.</p>
      <table className="w-full text-sm">
        <thead className="border-b text-xs text-muted-foreground"><tr><th className="w-1/3 py-2 pr-3 text-left font-medium">모델</th><th className="py-2 text-left font-medium">용도</th></tr></thead>
        <tbody>{(o.installed ?? []).map((name) => {
          const [role, why] = LLM_ROLES[name] ?? ["용도 미정", "설치만 되어 있고 쓰는 곳이 정해지지 않음"];
          return (
            <tr key={name} className="border-b align-top last:border-0">
              <td className="py-2 pr-3"><div className="font-medium">{name}</div><div className="text-xs text-muted-foreground">{role}{loaded.has(name) && <span className="ml-1 text-info">● 올라가 있음</span>}</div></td>
              <td className="py-2 text-xs leading-relaxed">{why}</td>
            </tr>
          );
        })}</tbody>
      </table>
      <div className="text-xs text-muted-foreground">
        지금 메모리에 올라간 모델: {(o.loaded ?? []).length ? (o.loaded ?? []).map((m) => `${m.name} (GPU ${fix(m.vramGb)}GB, ${kst(m.until)}까지)`).join(", ") : "없음 — 첫 요청 때 올라갑니다"}
      </div>
    </div>
  );
}

function Data({ d }: { d: Snapshot["data"] }) {
  if (!d.up) return <p className="p-4 text-sm text-destructive">DB 연결 실패: {d.error}</p>;
  const rows: [string, string][] = [["DB 크기", d.dbSize ?? "—"], ["가상매매 세션", num(d.sessions)], ["주문 / 체결", `${num(d.orders)} / ${num(d.fills)}`], ["DB 응답", `${fix(d.pingMs)}ms`]];
  return (
    <table className="tabular w-full text-sm"><tbody>
      {rows.map(([k, v]) => <tr key={k} className="border-b last:border-0"><td className="px-4 py-2">{k}</td><td className="px-4 py-2 text-right">{v}</td></tr>)}
    </tbody></table>
  );
}
