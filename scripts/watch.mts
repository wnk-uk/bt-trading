import { openDb } from '../lib/db.mts';
import { dayCandles } from '../lib/upbit.mts';
import { tpslPrices, TPSL_VARIANTS, isTpslVariant } from '../lib/exits.mts';

// 실시간 감시 — 모의 모드 (주문 없음, 기록만). 상시 실행: npm run watch
// 대상: 실시간 가상매매 익절·손절 변형(lib/exits.mts TPSL_VARIANTS: bo-tpsl 익절+10/손절−20, bo-tight 익절+20/손절−5)의
//   보유·진입 대기 포지션. 기준가 = 진입 봉(신호 다음 UTC 날짜) 시가.
// 업비트 웹소켓 체결가가 처음 닿은 쪽을 watch_events에 기록 → 일봉 가정(같은 날 둘 다면 손절 우선)과 실제 순서를 비교하는 근거.
// 실제 자동매매로 바꿀 때: 익절은 진입 직후 지정가 매도, 손절은 여기서 시장가 매도 주문을 내면 된다.
const WS_URL = 'wss://api.upbit.com/websocket/v1';
const RELOAD_MS = 5 * 60_000; // 대상 포지션 다시 읽기 (매일 작업이 새 포지션을 추가함)
const PING_MS = 60_000; // 업비트는 120초 무응답이면 연결을 끊음

type Target = { id: number; market: string; tpPx: number; slPx: number; since: string };
const log = (...a: unknown[]) => console.log(new Date().toISOString(), ...a);
const utcDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);

let targets = new Map<number, Target>();
const openCache = new Map<string, number>(); // `${market}:${date}` → 진입 봉 시가

/** 진입 봉 시가: DB에 있으면 DB, 아직 진행 중인 봉이면 업비트 REST. 진입 봉이 아직 시작 전이면 null. */
async function entryOpen(db: ReturnType<typeof openDb>, market: string, entryDate: string): Promise<number | null> {
  const key = `${market}:${entryDate}`;
  if (openCache.has(key)) return openCache.get(key)!;
  const row = db.prepare('SELECT open FROM candles WHERE market = ? AND date = ?').get(market, entryDate) as { open: number } | undefined;
  let open = row?.open ?? null;
  if (open == null) open = (await dayCandles(market)).find((c) => c.candle_date_time_utc.slice(0, 10) === entryDate)?.opening_price ?? null;
  if (open != null) openCache.set(key, open);
  return open;
}

async function loadTargets(): Promise<Map<number, Target>> {
  const db = openDb();
  try {
    const rows = db
      .prepare(
        `SELECT p.id, p.variant, p.market, p.signal_date, p.entry_date FROM paper_trades p
         LEFT JOIN watch_events w ON w.paper_id = p.id
         WHERE p.exit_signal_date IS NULL AND w.paper_id IS NULL`,
      )
      .all() as { id: number; variant: string; market: string; signal_date: string; entry_date: string | null }[];
    const next = new Map<number, Target>();
    const today = utcDate(Date.now());
    for (const r of rows) {
      if (!isTpslVariant(r.variant)) continue;
      const entryDate = r.entry_date ?? utcDate(Date.parse(r.signal_date) + 86_400_000);
      if (entryDate > today) continue;
      const o = await entryOpen(db, r.market, entryDate);
      if (o == null) continue;
      const { tpPx, slPx } = tpslPrices(o, TPSL_VARIANTS[r.variant].exit);
      next.set(r.id, { id: r.id, market: r.market, tpPx, slPx, since: targets.get(r.id)?.since ?? new Date().toISOString() });
    }
    return next;
  } finally {
    db.close();
  }
}

function record(t: Target, kind: 'tp' | 'sl', price: number, tradeMs: number) {
  const db = openDb();
  try {
    db.prepare('INSERT OR IGNORE INTO watch_events (paper_id, market, kind, trigger_px, price, trade_at, watching_since) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      t.id, t.market, kind, kind === 'tp' ? t.tpPx : t.slPx, price, new Date(tradeMs).toISOString(), t.since,
    );
  } finally {
    db.close();
  }
  targets.delete(t.id);
  log(`[모의 ${kind === 'tp' ? '익절' : '손절'}] #${t.id} ${t.market} 체결가 ${price} (기준 ${kind === 'tp' ? t.tpPx : t.slPx})`);
}

let ws: WebSocket | null = null;
let subscribed = '';

function connect() {
  const codes = [...new Set([...targets.values()].map((t) => t.market))].sort();
  subscribed = codes.join(',');
  if (!codes.length) {
    log('감시 대상 없음');
    return;
  }
  const sock = new WebSocket(WS_URL);
  sock.binaryType = 'arraybuffer';
  ws = sock;
  sock.onopen = () => {
    sock.send(JSON.stringify([{ ticket: `bt-watch-${Date.now()}` }, { type: 'ticker', codes }]));
    log(`연결 · ${codes.length}종목 · 포지션 ${targets.size}건`);
  };
  sock.onmessage = (ev) => {
    const text = typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data as ArrayBuffer);
    const m = JSON.parse(text) as { code?: string; trade_price?: number; trade_timestamp?: number };
    if (!m.code || m.trade_price == null) return;
    for (const t of [...targets.values()]) {
      if (t.market !== m.code) continue;
      if (m.trade_price <= t.slPx) record(t, 'sl', m.trade_price, m.trade_timestamp ?? Date.now());
      else if (m.trade_price >= t.tpPx) record(t, 'tp', m.trade_price, m.trade_timestamp ?? Date.now());
    }
  };
  sock.onclose = () => {
    if (ws !== sock) return; // 의도적으로 교체한 연결
    log('연결 끊김 · 5초 후 재연결');
    ws = null;
    setTimeout(connect, 5000);
  };
  sock.onerror = (e) => log('웹소켓 오류', (e as ErrorEvent).message ?? '');
}

async function refresh() {
  try {
    targets = await loadTargets();
  } catch (e) {
    log('대상 로드 실패', (e as Error).message);
    return;
  }
  const codes = [...new Set([...targets.values()].map((t) => t.market))].sort().join(',');
  if (codes === subscribed && (ws || !codes)) return;
  const old = ws;
  ws = null;
  old?.close();
  connect();
}

setInterval(() => ws?.readyState === WebSocket.OPEN && ws.send('PING'), PING_MS);
setInterval(refresh, RELOAD_MS);
log('실시간 감시 시작 (모의 모드 · 주문 없음)');
await refresh();
