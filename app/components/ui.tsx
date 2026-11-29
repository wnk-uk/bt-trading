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
    <div className="rounded-xl border bg-card p-4 shadow-sm">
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
        'inline-flex items-center gap-1 rounded-md border font-medium whitespace-nowrap transition-colors select-none',
        size === 'sm' ? 'px-2 py-0.5 text-xs' : 'px-3 py-1.5 text-sm',
        on ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card text-foreground hover:bg-accent',
      )}
    >
      {children}
    </Link>
  );
}

/** 섹션 카드 (제목 + 내용). */
export function Panel({ title, desc, right, className, children }: { title?: React.ReactNode; desc?: React.ReactNode; right?: React.ReactNode; className?: string; children: React.ReactNode }) {
  return (
    <section className={cn('rounded-xl border bg-card shadow-sm', className)}>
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
