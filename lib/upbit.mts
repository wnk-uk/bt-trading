// Upbit public quotation API (no key needed). Candle group limit: 10 req/s.
const BASE = 'https://api.upbit.com/v1';
const MIN_INTERVAL_MS = 110;

let last = 0;
async function get<T>(path: string): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const wait = last + MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    last = Date.now();
    let res: Response;
    try {
      res = await fetch(BASE + path, { headers: { accept: 'application/json' } });
    } catch (e) {
      // 일시적 네트워크 오류: 매일 수집 전체가 멈추지 않도록 재시도
      if (attempt < 5) { await new Promise((r) => setTimeout(r, 1000 * (attempt + 1))); continue; }
      throw e;
    }
    if (res.ok) return (await res.json()) as T;
    if ((res.status === 429 || res.status >= 500) && attempt < 5) {
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
      continue;
    }
    throw new Error(`Upbit ${res.status} ${path}: ${await res.text()}`);
  }
}

export type Market = { market: string; korean_name: string; english_name: string; warning: boolean };

/** All currently listed KRW markets. */
export async function krwMarkets(): Promise<Market[]> {
  type Raw = { market: string; korean_name: string; english_name: string; market_event?: { warning?: boolean } };
  const all = await get<Raw[]>('/market/all?isDetails=true');
  return all
    .filter((m) => m.market.startsWith('KRW-'))
    .map((m) => ({ market: m.market, korean_name: m.korean_name, english_name: m.english_name, warning: !!m.market_event?.warning }));
}

export type DayCandle = {
  candle_date_time_utc: string;
  opening_price: number;
  high_price: number;
  low_price: number;
  trade_price: number;
  candle_acc_trade_volume: number;
  candle_acc_trade_price: number;
};

/** Up to 200 daily candles strictly before `to` (ISO UTC), newest first. */
export function dayCandles(market: string, to?: string): Promise<DayCandle[]> {
  const q = new URLSearchParams({ market, count: '200' });
  if (to) q.set('to', to);
  return get<DayCandle[]>(`/candles/days?${q}`);
}
