// 차트 가이드·신호 통계 공용 표기.
export const pct = (x: number | null | undefined, d = 1) => (x == null ? "—" : `${(x * 100).toFixed(d)}%`);
/** 부호 있는 퍼센트 (수익률·차이). */
export const pp = (x: number | null | undefined, d = 1) => (x == null ? "—" : `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(d)}%`);
export const diffClass = (x: number | null | undefined) =>
  x == null || Math.abs(x) < 0.005 ? "text-muted-foreground" : x > 0 ? "text-up" : "text-down";
/** 기준선 대비 차이를 배경 농도로 (scale = 이 차이에서 최대 농도). */
export function diffBg(d: number | null | undefined, scale: number): React.CSSProperties | undefined {
  if (d == null || Math.abs(d) < 1e-9) return undefined;
  const a = Math.min(1, Math.abs(d) / scale) * 0.2 + 0.03;
  return { backgroundColor: `color-mix(in srgb, var(${d > 0 ? "--up" : "--down"}) ${Math.round(a * 100)}%, transparent)` };
}
/** 승률 차이 (%p). */
export const ptp = (x: number | null | undefined, d = 1) => (x == null ? "—" : `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(d)}%p`);
