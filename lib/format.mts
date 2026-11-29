// 화면·거래 설명(lib/explain.mts) 공용 숫자 표기.
/** KRW price: coin prices range from fractions of a won to ~1억, so precision scales with size. */
export const krw = (n: number) =>
  n >= 100
    ? n.toLocaleString('ko-KR', { maximumFractionDigits: 0 })
    : n >= 1
      ? n.toLocaleString('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      : n.toLocaleString('ko-KR', { maximumSignificantDigits: 4 });

/** KRW amount in 억 원. */
export const eok = (n: number) => `${(n / 1e8).toLocaleString('ko-KR', { maximumFractionDigits: n >= 1e10 ? 0 : 1 })}억`;

export const signedPct = (frac: number | null, digits = 1) =>
  frac == null ? '—' : `${frac > 0 ? '+' : ''}${(frac * 100).toFixed(digits)}%`;
