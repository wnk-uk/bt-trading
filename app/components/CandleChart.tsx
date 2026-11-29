import type { Bar } from '../../lib/db.mts';
import { krw, eok } from './ui';

// 자작 SVG 캔들차트 (서버 렌더링, 의존성 0). 가격 범위가 넓으면 로그 스케일.
// 실제 차트(거래 상세·차트 가이드 예시)와 시나리오 그림(bare = 가격·날짜 눈금 없음)에 같이 쓴다.
const W = 1000, PH = 360, VH = 90, GAP = 18, PAD_B = 30;
const FS = 17; // 글자 크기 (viewBox 단위 — 화면 폭에 맞춰 함께 커지고 작아짐)
// 선 위 라벨이 캔들·격자와 겹쳐도 읽히도록 배경색 테두리 (paint-order)
const halo = { paintOrder: 'stroke', stroke: 'var(--card)', strokeWidth: 5, strokeLinejoin: 'round' } as const;
// 양봉 빨강 · 음봉 파랑 (국내 관례, globals.css 토큰)
const UP = 'var(--up)', DOWN = 'var(--down)';
/** 이동평균선 색 — 선과 범례가 같이 쓴다. */
export const SMA_COLOR = { sma20: '#f59e0b', sma50: '#6366f1' } as const;

export type ChartMark = { i: number; label: string; color: string }; // 세로선 (셋업·신호·진입·청산)
export type ChartLevel = { price: number; label: string; color: string }; // 가로 점선 (익절·손절·박스·청산선)
export type ChartZone = { from: number; to: number; lo: number; hi: number; label: string; color: string }; // 색칠한 구간 (박스·되돌림 구간)
export type ChartLine = { values: (number | null)[]; color: string; label?: string; dash?: boolean; width?: number };
export type ChartSegment = { from: number; p1: number; to: number; p2: number; color: string; label?: string }; // 사선 (추세선·수렴선)
export type ChartSub = { label: string; lines: ChartLine[]; hlines?: { v: number; label: string }[] }; // 아래 보조 패널 (RSI·MACD) — 있으면 거래대금 대신

type Props = {
  bars: Bar[];
  sma20: (number | null)[];
  sma50: (number | null)[];
  marks?: ChartMark[];
  levels?: ChartLevel[];
  zones?: ChartZone[];
  lines?: ChartLine[];
  sub?: ChartSub;
  segments?: ChartSegment[];
  highlight?: number[]; // 강조할 캔들 (테두리)
  bare?: boolean; // 가격·날짜 눈금 숨김 (시나리오 그림)
};

export default function CandleChart({ bars, sma20, sma50, marks = [], levels = [], zones = [], lines = [], segments = [], sub, highlight = [], bare = false }: Props) {
  const PAD_R = bare ? 12 : 104;
  const H = PH + GAP + VH + (bare ? 8 : PAD_B);
  const n = bars.length;
  const lineVals = lines.flatMap((l) => l.values.filter((v): v is number => v != null));
  const lo = Math.min(...bars.map((b) => b.low), ...levels.map((l) => l.price), ...zones.map((z) => z.lo), ...lineVals);
  const hi = Math.max(...bars.map((b) => b.high), ...levels.map((l) => l.price), ...zones.map((z) => z.hi), ...lineVals);
  const log = hi / lo > 4;
  const f = log ? Math.log : (v: number) => v;
  const fLo = f(lo), fHi = f(hi);
  const y = (v: number) => 8 + (PH - 16) * (1 - (f(v) - fLo) / (fHi - fLo || 1));
  const plotW = W - PAD_R;
  const step = plotW / n;
  const x = (i: number) => i * step + step / 2;
  const bw = Math.max(1, step * 0.68);
  const vMax = Math.max(...bars.map((b) => b.value)) || 1;
  const vy = (v: number) => PH + GAP + VH * (1 - v / vMax);

  // 보조 패널 스케일
  const subVals = sub ? [...sub.lines.flatMap((l) => l.values.filter((v): v is number => v != null)), ...(sub.hlines ?? []).map((h) => h.v)] : [];
  const sLo = subVals.length ? Math.min(...subVals) : 0, sHi = subVals.length ? Math.max(...subVals) : 1;
  const sy = (v: number) => PH + GAP + 4 + (VH - 8) * (1 - (v - sLo) / (sHi - sLo || 1));

  const ticks = bare ? [] : Array.from({ length: 5 }, (_, k) => {
    const t = fLo + ((fHi - fLo) * k) / 4;
    return Number((log ? Math.exp(t) : t).toPrecision(3)); // 읽기 쉬운 눈금값 (유효숫자 3자리)
  }).filter((t) => t >= lo && t <= hi);

  // x축 라벨: 1년 이하면 월 시작, 그 이상이면 연 시작
  const byYear = n > 400;
  const xLabels: { i: number; text: string }[] = [];
  if (!bare) for (let i = 1; i < n; i++) {
    const [py, pm] = bars[i - 1].date.split('-');
    const [cy, cm] = bars[i].date.split('-');
    if (byYear ? cy !== py : cm !== pm) xLabels.push({ i, text: byYear ? cy : cm === '01' ? `${cy}.01` : `${+cm}월` });
  }

  const path = (vals: (number | null)[], yf: (v: number) => number) =>
    vals
      .map((v, i) => (v == null ? null : `${x(i).toFixed(1)},${yf(v).toFixed(1)}`))
      .reduce<string[]>((acc, p, i, arr) => {
        if (p) acc.push(`${i === 0 || !arr[i - 1] ? 'M' : 'L'}${p}`);
        return acc;
      }, [])
      .join('');

  const withTitles = n <= 400 && !bare;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full select-none" role="img" aria-label="가격 차트">
      {ticks.map((t) => (
        <g key={t}>
          <line x1={0} x2={plotW} y1={y(t)} y2={y(t)} className="stroke-border" strokeWidth={1} />
          <text x={plotW + 8} y={y(t) + 6} fontSize={FS} className="fill-muted-foreground tabular">{krw(t)}</text>
        </g>
      ))}
      {xLabels.map(({ i, text }) => (
        <g key={i}>
          <line x1={x(i)} x2={x(i)} y1={0} y2={PH + GAP + VH} className="stroke-border" strokeOpacity={0.5} strokeWidth={1} />
          <text x={x(i) + 4} y={H - 8} fontSize={FS} className="fill-muted-foreground">{text}</text>
        </g>
      ))}
      {bare && <line x1={0} x2={plotW} y1={PH + GAP / 2} y2={PH + GAP / 2} className="stroke-border" strokeWidth={1} />}

      {zones.map((z, k) => {
        const x0 = x(z.from) - step / 2, x1 = x(z.to) + step / 2;
        return (
          <g key={`z${k}`}>
            <rect x={x0} y={y(z.hi)} width={x1 - x0} height={Math.max(2, y(z.lo) - y(z.hi))} fill={z.color} fillOpacity={0.13} stroke={z.color} strokeWidth={2} strokeDasharray="6 4" rx={4} />
            <text x={x0 + 6} y={y(z.hi) + FS + 3} fill={z.color} fontSize={FS} fontWeight={700} style={halo}>{z.label}</text>
          </g>
        );
      })}

      {!sub && !bare && <text x={plotW + 8} y={PH + GAP + 16} fontSize={FS - 2} className="fill-muted-foreground">{eok(vMax)}</text>}
      {!sub && bare && <text x={6} y={PH + GAP + 18} fontSize={FS - 2} className="fill-muted-foreground">거래량</text>}

      {bars.map((b, i) => {
        const color = b.close >= b.open ? UP : DOWN;
        const top = y(Math.max(b.open, b.close));
        const h = Math.max(1.5, y(Math.min(b.open, b.close)) - top);
        return (
          <g key={b.date}>
            {withTitles && (
              <title>{`${b.date}  시 ${krw(b.open)}  고 ${krw(b.high)}  저 ${krw(b.low)}  종 ${krw(b.close)}  거래대금 ${eok(b.value)}`}</title>
            )}
            <line x1={x(i)} x2={x(i)} y1={y(b.high)} y2={y(b.low)} stroke={color} strokeWidth={bare ? 2 : 1} />
            <rect x={x(i) - bw / 2} y={top} width={bw} height={h} fill={color} />
            {!sub && <rect x={x(i) - bw / 2} y={vy(b.value)} width={bw} height={PH + GAP + VH - vy(b.value)} fill={color} opacity={0.45} />}
          </g>
        );
      })}
      {highlight.filter((i) => i >= 0 && i < n).map((i) => (
        <rect key={`h${i}`} x={x(i) - bw / 2 - 6} y={y(bars[i].high) - 6} width={bw + 12} height={y(bars[i].low) - y(bars[i].high) + 12} fill="none" stroke="var(--foreground)" strokeWidth={2.5} rx={5} />
      ))}

      <path d={path(sma20, y)} fill="none" stroke={SMA_COLOR.sma20} strokeWidth={2.2} />
      <path d={path(sma50, y)} fill="none" stroke={SMA_COLOR.sma50} strokeWidth={2.2} />
      {lines.map((l, k) => (
        <path key={`l${k}`} d={path(l.values, y)} fill="none" stroke={l.color} strokeWidth={l.width ?? 2.2} strokeDasharray={l.dash ? '6 4' : undefined} />
      ))}

      {segments.map((g, k) => (
        <g key={`g${k}`}>
          <line x1={x(g.from)} y1={y(g.p1)} x2={x(g.to)} y2={y(g.p2)} stroke={g.color} strokeWidth={2.6} strokeLinecap="round" />
          {g.label && <text x={(x(g.from) + x(g.to)) / 2} y={(y(g.p1) + y(g.p2)) / 2 - 8} textAnchor="middle" fill={g.color} fontSize={FS - 1} fontWeight={700} style={halo}>{g.label}</text>}
        </g>
      ))}

      {sub && (
        <g>
          <text x={6} y={PH + GAP + 18} fontSize={FS - 2} fontWeight={600} className="fill-muted-foreground" style={halo}>{sub.label}</text>
          {(sub.hlines ?? []).map((h) => (
            <g key={h.label}>
              <line x1={0} x2={plotW} y1={sy(h.v)} y2={sy(h.v)} className="stroke-muted-foreground" strokeOpacity={0.6} strokeWidth={1.2} strokeDasharray="5 4" />
              <text x={plotW - 4} y={sy(h.v) - 4} textAnchor="end" fontSize={FS - 3} className="fill-muted-foreground" style={halo}>{h.label}</text>
            </g>
          ))}
          {sub.lines.map((l, k) => <path key={`s${k}`} d={path(l.values, sy)} fill="none" stroke={l.color} strokeWidth={l.width ?? 2.2} />)}
        </g>
      )}

      {levels.map((l, k) => (
        <g key={l.label}>
          <line x1={0} x2={plotW} y1={y(l.price)} y2={y(l.price)} stroke={l.color} strokeWidth={1.8} strokeDasharray="7 5" />
          {/* 같은 가격대 라벨이 겹치지 않도록 가로로 엇갈리게, 맨 위 선은 선 아래에 표시 */}
          <text x={6 + (k % 3) * 230} y={y(l.price) < 24 ? y(l.price) + FS + 2 : y(l.price) - 6} fill={l.color} fontSize={FS} fontWeight={600} style={halo}>{l.label}{bare ? '' : ` ${krw(l.price)}`}</text>
        </g>
      ))}
      {marks.map((m, k) => (
        <g key={k}>
          <line x1={x(m.i)} x2={x(m.i)} y1={0} y2={PH} stroke={m.color} strokeWidth={2} opacity={0.75} />
          <text x={x(m.i) + (x(m.i) > plotW - 160 ? -5 : 5)} textAnchor={x(m.i) > plotW - 160 ? 'end' : 'start'} y={FS + 2 + (k % 3) * (FS + 4)} fill={m.color} fontSize={FS} fontWeight={700} style={halo}>{m.label}</text>
        </g>
      ))}
      {log && <text x={plotW - 6} y={PH - 8} textAnchor="end" fontSize={FS - 2} className="fill-muted-foreground">로그 스케일</text>}
    </svg>
  );
}

/** 20·50일선 범례 (차트 아래 한 줄에 넣는 조각). */
export function SmaLegend() {
  return (
    <>
      <span><span style={{ color: SMA_COLOR.sma20 }}>━</span> 20일선</span>
      <span><span style={{ color: SMA_COLOR.sma50 }}>━</span> 50일선</span>
    </>
  );
}
