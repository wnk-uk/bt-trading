import type { DatabaseSync } from 'node:sqlite';

// 시가총액 (CoinGecko 공개 API, 키 없음). 업비트 API에는 시총이 없다.
// 매칭: 심볼이 같고 영문 이름이 맞는 코인 → 없으면 심볼이 유일한 코인. 업비트가 붙인 숫자 접미사(META2 등)는 떼고 다시 시도.
// 못 찾으면 행을 만들지 않음 → 투입액은 가장 작은 시총 등급 (lib/sizing.mts).
type Coin = { id: string; symbol: string; name: string; market_cap: number | null; market_cap_rank: number | null };
const PAGES = 6; // 시총 상위 1500개. 그 밖은 어차피 가장 작은 등급
const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, '');

async function fetchCoins(): Promise<Coin[]> {
  const all: Coin[] = [];
  for (let p = 1; p <= PAGES; p++) {
    for (let attempt = 0; ; attempt++) {
      const r = await fetch(`https://api.coingecko.com/api/v3/coins/markets?vs_currency=krw&order=market_cap_desc&per_page=250&page=${p}`);
      if (r.ok) {
        all.push(...((await r.json()) as Coin[]));
        break;
      }
      if (r.status === 429 && attempt < 3) {
        await new Promise((res) => setTimeout(res, 30_000)); // 무료 등급 분당 호출 제한
        continue;
      }
      throw new Error(`CoinGecko ${r.status} page ${p}`);
    }
    await new Promise((res) => setTimeout(res, 6_000));
  }
  return all;
}

function match(coins: Coin[], market: string, englishName: string): Coin | null {
  const base = market.slice(4).toLowerCase();
  for (const sym of [base, base.replace(/\d+$/, '')]) {
    const c = coins.filter((x) => x.symbol.toLowerCase() === sym && x.market_cap);
    const n = norm(englishName);
    // 정규화 후 빈 이름('' 은 어떤 문자열에도 포함됨)이면 이름 매칭을 하지 않는다
    const byName = n === '' ? undefined : c.find((x) => { const cn = norm(x.name); return cn !== '' && (cn === n || cn.includes(n) || n.includes(cn)); });
    if (byName) return byName;
    if (sym === base && c.length === 1) return c[0];
  }
  return null;
}

/** 상장 중인 업비트 KRW 종목의 시총을 갱신. 반환: 매칭 수 / 전체. */
export async function updateMarketCaps(db: DatabaseSync): Promise<{ matched: number; total: number }> {
  const coins = await fetchCoins();
  const markets = db.prepare('SELECT market, english_name FROM markets WHERE delisted_at IS NULL').all() as { market: string; english_name: string }[];
  const now = new Date().toISOString();
  const up = db.prepare(
    'INSERT INTO market_caps (market, cg_id, mcap_krw, rank, fetched_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(market) DO UPDATE SET cg_id = excluded.cg_id, mcap_krw = excluded.mcap_krw, rank = excluded.rank, fetched_at = excluded.fetched_at',
  );
  let matched = 0;
  db.exec('BEGIN');
  db.prepare('DELETE FROM market_caps').run(); // 매칭이 사라진 종목에 옛 값이 남지 않도록
  for (const m of markets) {
    const c = match(coins, m.market, m.english_name);
    if (!c) continue;
    up.run(m.market, c.id, c.market_cap, c.market_cap_rank, now);
    matched++;
  }
  db.exec('COMMIT');
  return { matched, total: markets.length };
}

export type MarketCap = { mcap: number; rank: number | null; fetchedAt: string };
export function getMarketCaps(db: DatabaseSync): Map<string, MarketCap> {
  const rows = db.prepare('SELECT market, mcap_krw, rank, fetched_at FROM market_caps').all() as { market: string; mcap_krw: number; rank: number | null; fetched_at: string }[];
  return new Map(rows.map((r) => [r.market, { mcap: r.mcap_krw, rank: r.rank, fetchedAt: r.fetched_at }]));
}
