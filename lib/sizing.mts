// 거래당 투입액 (2026-11-28 사용자 확정: 시총·유동성이 작은 종목은 비중을 적게).
//   투입액 = 기본 금액 × 유동성 비중 × 시총 비중, 단 그 종목 하루 평균 거래대금의 0.5%를 넘지 않음.
//   유동성 비중은 과거 가상매매에도 적용(신호일 20일 평균 거래대금 — 과거 데이터로 검증 가능).
//   시총 비중은 실시간 가상매매에만 적용(CoinGecko 현재 시총 — 과거 시총 이력이 없어 과거 검증 불가).
export const BASE_STAKE = 1_000_000;
export const MAX_ADV_SHARE = 0.005;

export const ADV_WEIGHTS: { min: number; w: number; label: string }[] = [
  { min: 5_000_000_000, w: 1, label: '거래대금 50억 이상' },
  { min: 1_000_000_000, w: 0.5, label: '거래대금 10~50억' },
  { min: 0, w: 0.25, label: '거래대금 10억 미만' },
];
export const CAP_WEIGHTS: { min: number; w: number; label: string }[] = [
  { min: 1_000_000_000_000, w: 1, label: '시총 1조 이상' },
  { min: 300_000_000_000, w: 0.75, label: '시총 3000억~1조' },
  { min: 100_000_000_000, w: 0.5, label: '시총 1000억~3000억' },
  { min: 0, w: 0.25, label: '시총 1000억 미만·확인 안 됨' },
];

const tier = (t: { min: number; w: number; label: string }[], v: number) => t.find((x) => v >= x.min)!;
export const advTier = (adv: number | null | undefined) => tier(ADV_WEIGHTS, adv ?? 0);
/** mcap: undefined = 시총 반영 안 함(과거 가상매매), null = 확인 안 됨(가장 작은 등급). */
export const capTier = (mcap: number | null | undefined) => (mcap === undefined ? null : tier(CAP_WEIGHTS, mcap ?? 0));

export function stakeFor(adv: number | null | undefined, mcap?: number | null): number {
  const w = advTier(adv).w * (capTier(mcap)?.w ?? 1);
  return Math.round(Math.min(BASE_STAKE * w, (adv ?? 0) * MAX_ADV_SHARE));
}
