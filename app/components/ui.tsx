import Link from 'next/link';
import type { TechniqueStatus } from '../../lib/techniques.mts';
import { cn } from '@/lib/utils';

export { krw, eok, signedPct } from '../../lib/format.mts';

export const STATUS_STYLE: Record<TechniqueStatus, string> = {
  live: 'bg-info-soft text-info',
  passed: 'bg-up-soft text-up',
  failed: 'bg-down-soft text-down',
  hypothesis: 'bg-warn-soft text-warn',
};

export const retClass = (x: number | null) =>
  x == null || Math.abs(x) < 1e-9
    ? 'text-muted-foreground'
    : x > 0
      ? 'text-up'
      : 'text-down';

export function Stat({ label, value, sub, cls = '' }: { label: string; value: React.ReactNode; sub?: React.ReactNode; cls?: string }) {
  return (
    <div className="rounded-md border bg-card p-4">
      <div className="text-sm font-medium text-muted-foreground">{label}</div>
      <div className={`tabular mt-1.5 text-2xl font-semibold tracking-tight ${cls}`}>{value}</div>
      {sub && <div className="tabular mt-1 text-xs leading-relaxed text-muted-foreground">{sub}</div>}
    </div>
  );
}

/** 필터·선택 칩 (링크). 선택된 칩은 진하게. */
export function Chip({ href, on, title, size = 'md', children }: { href: string; on: boolean; title?: string; size?: 'sm' | 'md'; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      title={title}
      className={cn(
        'inline-flex items-center gap-1 rounded-sm border font-medium whitespace-nowrap transition-colors select-none',
        size === 'sm' ? 'px-2 py-0.5 text-xs' : 'px-3 py-1.5 text-sm',
        on ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card text-foreground hover:border-ring',
      )}
    >
      {children}
    </Link>
  );
}

/** 섹션 카드 (제목 + 내용). */
export function Panel({ title, desc, right, className, children }: { title?: React.ReactNode; desc?: React.ReactNode; right?: React.ReactNode; className?: string; children: React.ReactNode }) {
  return (
    <section className={cn('rounded-md border bg-card', className)}>
      {(title || right) && (
        <div className="flex flex-wrap items-end justify-between gap-2 border-b px-4 py-3">
          <div>
            {title && <h2 className="text-base font-semibold">{title}</h2>}
            {desc && <p className="mt-0.5 text-sm text-muted-foreground">{desc}</p>}
          </div>
          {right}
        </div>
      )}
      {children}
    </section>
  );
}

/** 승률 축: 비율 → 왼쪽 위치(%). 범위 밖은 양 끝에 붙인다. WinScale·통계 분포가 같이 쓴다. */
export const winAxis = (min: number, max: number) => (v: number) => `${((Math.min(max, Math.max(min, v)) - min) / (max - min)) * 100}%`;
/** 50% 실선 눈금. */
export const HalfLine = ({ at }: { at: (v: number) => string }) => <span className="absolute inset-y-0 w-px bg-foreground/60" style={{ left: at(0.5) }} />;
/** 기준선(아무 날이나 샀을 때) 점선 눈금. */
export const BaseLine = ({ at, base, className = 'inset-y-0' }: { at: (v: number) => string; base: number; className?: string }) => (
  <span className={cn('absolute w-0 border-l border-dashed border-muted-foreground', className)} style={{ left: at(base) }} />
);

/**
 * 승률 눈금: 기준선(아무 날이나 샀을 때)에서 이 승률까지를 막대로, 50%는 실선 눈금으로.
 * 막대가 오른쪽(빨강)이면 기준선보다 나음, 왼쪽(파랑)이면 못함. 점이 50% 선을 넘어야 "이긴 날이 더 많음".
 */
export function WinScale({ win, base, min = 0.2, max = 0.6, className }: { win: number | null | undefined; base?: number; min?: number; max?: number; className?: string }) {
  const at = winAxis(min, max);
  const half = 0.5 >= min && 0.5 <= max;
  return (
    <span aria-hidden className={cn('relative inline-block h-3.5 w-28 align-middle', className)}>
      <span className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-border" />
      {half && <HalfLine at={at} />}
      {base != null && <BaseLine at={at} base={base} className="inset-y-0.5" />}
      {win != null && base != null && (
        <span
          className={cn('absolute top-1/2 h-1.5 -translate-y-1/2', win >= base ? 'bg-up/45' : 'bg-down/45')}
          style={win >= base ? { left: at(base), right: `calc(100% - ${at(win)})` } : { left: at(win), right: `calc(100% - ${at(base)})` }}
        />
      )}
      {win != null && <span className={cn('absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full', base == null ? 'bg-foreground' : win >= base ? 'bg-up' : 'bg-down')} style={{ left: at(win) }} />}
    </span>
  );
}
