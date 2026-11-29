import type { Bar } from '../../lib/db.mts';
import { krw, eok } from './ui';

// 자작 SVG 캔들차트 (서버 렌더링, 의존성 0). 가격 범위가 넓으면 로그 스케일.
const W = 1000, PH = 340, VH = 80, GAP = 18, PAD_R = 76, PAD_B = 22;
const H = PH + GAP + VH + PAD_B;
const UP = '#10b981', DOWN = '#f43f5e';

export type ChartMark = { i: number; label: string; color: string }; // 세로선 (거래 상세: 셋업·신호·진입·청산)
export type ChartLevel = { price: number; label: string; color: string }; // 가로 점선 (익절·손절·박스·청산선)

export default function CandleChart({ bars, sma20, sma50, marks = [], levels = [] }: { bars: Bar[]; sma20: (number | null)[]; sma50: (number | null)[]; marks?: ChartMark[]; levels?: ChartLevel[] }) {
  const n = bars.length;
  const lo = Math.min(...bars.map((b) => b.low), ...levels.map((l) => l.price));
  const hi = Math.max(...bars.map((b) => b.high), ...levels.map((l) => l.price));
  const log = hi / lo > 4;
  const f = log ? Math.log : (v: number) => v;
  const fLo = f(lo), fHi = f(hi);
  const y = (v: number) => 6 + (PH - 12) * (1 - (f(v) - fLo) / (fHi - fLo || 1));
  const plotW = W - PAD_R;
  const step = plotW / n;
  const x = (i: number) => i * step + step / 2;
  const bw = Math.max(1, step * 0.7);
  const vMax = Math.max(...bars.map((b) => b.value)) || 1;
  const vy = (v: number) => PH + GAP + VH * (1 - v / vMax);

  const ticks = Array.from({ length: 5 }, (_, k) => {
    const t = fLo + ((fHi - fLo) * k) / 4;
    return Number((log ? Math.exp(t) : t).toPrecision(3)); // 읽기 쉬운 눈금값 (유효숫자 3자리)
  }).filter((t) => t >= lo && t <= hi);

  // x축 라벨: 1년 이하면 월 시작, 그 이상이면 연 시작
  const byYear = n > 400;
  const xLabels: { i: number; text: string }[] = [];
  for (let i = 1; i < n; i++) {
    const [py, pm] = bars[i - 1].date.split('-');
    const [cy, cm] = bars[i].date.split('-');
    if (byYear ? cy !== py : cm !== pm) xLabels.push({ i, text: byYear ? cy : cm === '01' ? `${cy}.01` : `${+cm}월` });
  }

  const line = (vals: (number | null)[]) =>
    vals
      .map((v, i) => (v == null ? null : `${x(i).toFixed(1)},${y(v).toFixed(1)}`))
      .reduce<string[]>((acc, p, i, arr) => {
        if (p) acc.push(`${i === 0 || !arr[i - 1] ? 'M' : 'L'}${p}`);
        return acc;
      }, [])
      .join('');

  const withTitles = n <= 400;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full select-none" role="img" aria-label="가격 차트">
      {ticks.map((t) => (
        <g key={t}>
          <line x1={0} x2={plotW} y1={y(t)} y2={y(t)} className="stroke-zinc-200 dark:stroke-zinc-800" strokeWidth={1} />
          <text x={plotW + 6} y={y(t) + 4} className="fill-zinc-500 text-[11px] tabular">{krw(t)}</text>
        </g>
      ))}
      {xLabels.map(({ i, text }) => (
        <g key={i}>
          <line x1={x(i)} x2={x(i)} y1={0} y2={PH + GAP + VH} className="stroke-zinc-100 dark:stroke-zinc-900" strokeWidth={1} />
          <text x={x(i) + 3} y={H - 6} className="fill-zinc-500 text-[11px]">{text}</text>
        </g>
      ))}
      <text x={plotW + 6} y={PH + GAP + 10} className="fill-zinc-500 text-[10px]">{eok(vMax)}</text>

      {bars.map((b, i) => {
        const color = b.close >= b.open ? UP : DOWN;
        const top = y(Math.max(b.open, b.close));
        const h = Math.max(1, y(Math.min(b.open, b.close)) - top);
        return (
          <g key={b.date}>
            {withTitles && (
              <title>{`${b.date}  시 ${krw(b.open)}  고 ${krw(b.high)}  저 ${krw(b.low)}  종 ${krw(b.close)}  거래대금 ${eok(b.value)}`}</title>
            )}
            <line x1={x(i)} x2={x(i)} y1={y(b.high)} y2={y(b.low)} stroke={color} strokeWidth={1} />
            <rect x={x(i) - bw / 2} y={top} width={bw} height={h} fill={color} />
            <rect x={x(i) - bw / 2} y={vy(b.value)} width={bw} height={PH + GAP + VH - vy(b.value)} fill={color} opacity={0.45} />
          </g>
        );
      })}
      <path d={line(sma20)} fill="none" stroke="#f59e0b" strokeWidth={1.5} />
      <path d={line(sma50)} fill="none" stroke="#6366f1" strokeWidth={1.5} />
      {levels.map((l, k) => (
        <g key={l.label}>
          <line x1={0} x2={plotW} y1={y(l.price)} y2={y(l.price)} stroke={l.color} strokeWidth={1.2} strokeDasharray="5 4" />
          {/* 같은 가격대 라벨이 겹치지 않도록 가로로 엇갈리게, 맨 위 선은 선 아래에 표시 */}
          <text x={4 + k * 170} y={y(l.price) < 16 ? y(l.price) + 13 : y(l.price) - 4} fill={l.color} className="text-[11px]">{l.label} {krw(l.price)}</text>
        </g>
      ))}
      {marks.map((m, k) => (
        <g key={k}>
          <line x1={x(m.i)} x2={x(m.i)} y1={0} y2={PH} stroke={m.color} strokeWidth={1.2} opacity={0.7} />
          <text x={x(m.i) + 3} y={14 + (k % 2) * 13} fill={m.color} className="text-[11px] font-medium">{m.label}</text>
        </g>
      ))}
      {log && <text x={6} y={16} className="fill-zinc-400 text-[11px]">로그 스케일</text>}
    </svg>
  );
}
