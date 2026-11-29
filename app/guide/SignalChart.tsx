import CandleChart, { type ChartLevel, type ChartLine, type ChartMark, type ChartSub } from "../components/CandleChart";
import type { ChartSignal, Ctx } from "../../lib/signals.mts";

// 차트 신호를 차트 위에 그린다: 판정에 쓴 선·구간(박스 등)·보조지표·신호 캔들 강조. 실제 예시와 시나리오 그림이 같이 쓴다.
// 신호 캔들·추세선 = 잉크색 (빨강 양봉·파랑 음봉과 겹치지 않게), 진입 = 실시간과 같은 청록
export const SIG_COLOR = { signal: "var(--foreground)", entry: "var(--info)", zone: "#a855f7", level: "#a855f7", end: "#a1a1aa" };

export default function SignalChart({ sg, x, i, from, to, bare = false, marks = [], levels = [] }: {
  sg: ChartSignal; x: Ctx; i: number; from: number; to: number; bare?: boolean; marks?: ChartMark[]; levels?: ChartLevel[];
}) {
  const sl = <T,>(a: T[]) => a.slice(from, to + 1);
  const zones = (sg.zones?.(x, i) ?? []).map((z) => ({ ...z, from: Math.max(0, z.from - from), to: Math.min(to - from, z.to - from), color: SIG_COLOR.zone }));
  const lines: ChartLine[] = [];
  if (sg.overlay?.includes("sma200")) lines.push({ values: sl(x.sma200), color: "#ec4899" });
  if (sg.overlay?.includes("sma5")) lines.push({ values: sl(x.sma5), color: "#06b6d4" });
  if (sg.overlay?.includes("ichimoku")) lines.push({ values: sl(x.spanA), color: "#22c55e", dash: true, width: 1.8 }, { values: sl(x.spanB), color: "#ef4444", dash: true, width: 1.8 }, { values: sl(x.tenkan), color: "#0ea5e9", width: 1.6 }, { values: sl(x.kijun), color: "#a16207", width: 1.6 });
  if (sg.overlay?.includes("bb")) lines.push({ values: sl(x.bbUp), color: "#94a3b8", dash: true, width: 1.8 }, { values: sl(x.bbLo), color: "#94a3b8", dash: true, width: 1.8 });
  const sub: ChartSub | undefined =
    sg.sub === "rsi" ? { label: "RSI(14)", lines: [{ values: sl(x.rsi14), color: "#8b5cf6" }], hlines: [{ v: 70, label: "70" }, { v: 30, label: "30 과매도" }] }
    : sg.sub === "macd" ? { label: "MACD (보라) · 시그널 (주황)", lines: [{ values: sl(x.macd), color: "#8b5cf6" }, { values: sl(x.macdSig), color: "#f97316" }], hlines: [{ v: 0, label: "0" }] }
    : sg.sub === "stoch" ? { label: "스토캐스틱 %K (보라) · %D (주황)", lines: [{ values: sl(x.stK), color: "#8b5cf6" }, { values: sl(x.stD), color: "#f97316" }], hlines: [{ v: 80, label: "80" }, { v: 20, label: "20 과매도" }] }
    : sg.sub === "adx" ? { label: "ADX (검정) · +DI (초록) · −DI (빨강)", lines: [{ values: sl(x.adx), color: "#64748b", width: 2.6 }, { values: sl(x.pdi), color: "#10b981" }, { values: sl(x.mdi), color: "#f43f5e" }], hlines: [{ v: 25, label: "25 추세" }] }
    : sg.sub === "obv" ? { label: "OBV (누적 거래대금)", lines: [{ values: sl(x.obv), color: "#8b5cf6" }] }
    : undefined;
  const span = sg.key === "bull-engulfing" || sg.key === "bull-harami" ? 2 : sg.key === "morning-star" || sg.key === "three-soldiers" ? 3 : 1;
  const highlight = Array.from({ length: span }, (_, k) => i - k - from);
  const segments = (sg.segments?.(x, i) ?? []).map((g) => ({ ...g, from: g.from - from, to: g.to - from, color: SIG_COLOR.signal }));
  return (
    <CandleChart
      bars={sl(x.s.bars)}
      sma20={sl(x.s.sma20)}
      sma50={sl(x.s.sma50)}
      zones={zones}
      lines={lines}
      sub={sub}
      segments={segments}
      highlight={highlight}
      bare={bare}
      marks={marks}
      levels={[...(sg.levels?.(x, i) ?? []).map((l) => ({ ...l, color: SIG_COLOR.level })), ...levels]}
    />
  );
}

/** 범례 (차트 아래 한 줄). */
export function SignalLegend({ sg }: { sg: ChartSignal }) {
  return (
    <>
      <span><span style={{ color: "#f59e0b" }}>━</span> 20일선</span>
      <span><span style={{ color: "#6366f1" }}>━</span> 50일선</span>
      {sg.overlay?.includes("sma200") && <span><span style={{ color: "#ec4899" }}>━</span> 200일선</span>}
      {sg.overlay?.includes("sma5") && <span><span style={{ color: "#06b6d4" }}>━</span> 5일선</span>}
      {sg.overlay?.includes("ichimoku") && <span><span style={{ color: "#22c55e" }}>┅</span>/<span style={{ color: "#ef4444" }}>┅</span> 구름 (선행스팬 A/B) · <span style={{ color: "#0ea5e9" }}>━</span> 전환선 · <span style={{ color: "#a16207" }}>━</span> 기준선</span>}
      {sg.segments && <span><span style={{ color: SIG_COLOR.signal }}>╱</span> 추세선</span>}
      {sg.overlay?.includes("bb") && <span><span style={{ color: "#94a3b8" }}>┅</span> 볼린저밴드 (20일선 ± 2σ)</span>}
      {sg.zones && <span><span style={{ color: SIG_COLOR.zone }}>▨</span> 판정 구간</span>}
      <span><span style={{ color: SIG_COLOR.signal }}>▢</span> 신호 캔들</span>
    </>
  );
}
