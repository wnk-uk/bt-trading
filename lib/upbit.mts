// Upbit public quotation API (no key needed). Candle group limit: 10 req/s.
const BASE = 'https://api.upbit.com/v1';
const MIN_INTERVAL_MS = 110;

let last = 0;
async function get<T>(path: string): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const wait = last + MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    last = Date.now();
    let err: unknown;
    const res = await fetch(BASE + path, { headers: { accept: 'application/json' } }).catch((e) => ((err = e), null));
    if (res?.ok) return (await res.json()) as T;
    // 네트워크 오류·429·5xx는 일시적 — 매일 수집 전체가 멈추지 않도록 백오프 재시도
    if ((!res || res.status === 429 || res.status >= 500) && attempt < 5) {
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
      continue;
    }
    throw res ? new Error(`Upbit ${res.status} ${path}: ${await res.text()}`) : err;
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

export type Ticker = { market: string; trade_price: number; timestamp: number };
/** 현재가 (여러 종목 한 번에, 100개씩 나눠 요청). */
export async function tickers(markets: string[]): Promise<Map<string, Ticker>> {
  const out = new Map<string, Ticker>();
  for (let k = 0; k < markets.length; k += 100) {
    const part = markets.slice(k, k + 100);
    for (const t of await get<Ticker[]>(`/ticker?markets=${part.join(',')}`)) out.set(t.market, t);
  }
  return out;
}

/** Up to 200 minute candles (unit = 1·3·5·15·30·60·240분) strictly before `to` (ISO UTC), newest first. */
export function minuteCandles(market: string, unit: number, to?: string): Promise<DayCandle[]> {
  const q = new URLSearchParams({ market, count: '200' });
  if (to) q.set('to', to);
  return get<DayCandle[]>(`/candles/minutes/${unit}?${q}`);
}
