import type { Trend } from '../../lib/indicators.mts';

export { krw, eok, signedPct } from '../../lib/format.mts';

export const retClass = (x: number | null) =>
  x == null || Math.abs(x) < 1e-9
    ? 'text-zinc-500'
    : x > 0
      ? 'text-emerald-600 dark:text-emerald-400'
      : 'text-rose-600 dark:text-rose-400';

const TREND: Record<Trend, { label: string; cls: string }> = {
  up: { label: '상승', cls: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' },
  sideways: { label: '횡보', cls: 'bg-zinc-500/15 text-zinc-600 dark:text-zinc-400' },
  down: { label: '하락', cls: 'bg-rose-500/10 text-rose-600 dark:text-rose-400' },
};

export function TrendBadge({ trend }: { trend: Trend | null }) {
  const t = trend ? TREND[trend] : { label: '이력 부족', cls: 'bg-zinc-500/10 text-zinc-500' };
  return (
    <span
      title="참고용: 종가·20일·50일 이동평균 배열 (미검증)"
      className={`inline-block whitespace-nowrap rounded px-2 py-0.5 text-xs font-medium ${t.cls}`}
    >
      {t.label}
    </span>
  );
}

export function WarningBadge() {
  return (
    <span title="업비트 투자유의 지정 — 진입 대상에서 제외" className="ml-1.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-600 dark:text-amber-400">
      유의
    </span>
  );
}

export function Stat({ label, value, sub, cls = '' }: { label: string; value: React.ReactNode; sub?: React.ReactNode; cls?: string }) {
  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
      <div className="text-xs text-zinc-500">{label}</div>
      <div className={`tabular mt-1 text-lg font-semibold ${cls}`}>{value}</div>
      {sub && <div className="tabular mt-0.5 text-xs text-zinc-500">{sub}</div>}
    </div>
  );
}
