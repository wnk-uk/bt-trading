import { openDb } from '../lib/db.mts';
import { hourClose, onTick, openTpsl, openMarkets, savePrices, snapshotEquity, type LiveTrade } from '../lib/live.mts';
import { refreshTechniqueStats } from '../lib/investors.mts';
import { writeRoundTable } from '../lib/roundtable.mts';
import { krwMarkets } from '../lib/upbit.mts';
import { collect1h, hourKey } from '../lib/candles1h.mts';

// 실시간 매매 엔진 — 상시 실행 (npm run live, 작업 스케줄러 bt-live). 가상 체결만 하고 주문은 내지 않는다.
//   매시 정각 직후: 전 종목 1시간봉 수집 → (하루 한 번) 기법 성적 갱신 → 마감 처리(매도·기법 고르기·매수) → 평가액 기록
//   매일 KST 09시 마감 뒤: 원형 탁자(보고·피드백)
//   장중: 업비트 웹소켓 체결가로 익절·손절 즉시 기록, 현재가 1분마다 저장
const WS_URL = 'wss://api.upbit.com/websocket/v1';
const log = (...a: unknown[]) => console.log(new Date().toISOString(), ...a);

let open: LiveTrade[] = [];
const lastPx = new Map<string, number>();
let ws: WebSocket | null = null;
let subscribed = '';

function reload() {
  const db = openDb();
  try { open = openTpsl(db); return openMarkets(db); } finally { db.close(); }
}

function connect(codes: string[]) {
  subscribed = codes.join(',');
  if (!codes.length) { log('보유 종목 없음 · 웹소켓 대기'); return; }
  const sock = new WebSocket(WS_URL);
  sock.binaryType = 'arraybuffer';
  ws = sock;
  sock.onopen = () => { sock.send(JSON.stringify([{ ticket: `bt-live-${Date.now()}` }, { type: 'ticker', codes }])); log(`웹소켓 연결 · ${codes.length}종목 · 익절·손절 감시 ${open.length}건`); };
  sock.onmessage = (ev) => {
    const m = JSON.parse(typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data as ArrayBuffer)) as { code?: string; trade_price?: number; trade_timestamp?: number };
    if (!m.code || m.trade_price == null) return;
    lastPx.set(m.code, m.trade_price);
    if (!open.some((t) => t.market === m.code)) return;
    const db = openDb();
    try {
      const done = onTick(db, m.code, m.trade_price, new Date(m.trade_timestamp ?? Date.now()).toISOString(), open);
      for (const t of done) log(`[가상 ${m.trade_price <= (t.sl_px ?? 0) ? '손절' : '익절'}] 투자자 #${t.investor_id} ${t.market} ${m.trade_price}`);
      if (done.length) open = open.filter((t) => !done.includes(t));
    } finally {
      db.close();
    }
  };
  sock.onclose = () => { if (ws !== sock) return; ws = null; log('웹소켓 끊김 · 5초 후 재연결'); setTimeout(() => connect(subscribed ? subscribed.split(',') : []), 5000); };
  sock.onerror = (e) => log('웹소켓 오류', (e as ErrorEvent).message ?? '');
}

function resubscribe() {
  const codes = reload().sort();
  if (codes.join(',') === subscribed && (ws || !codes.length)) return;
  const old = ws; ws = null; old?.close();
  connect(codes);
}

const lastClose = () => { const db = openDb(); try { return (db.prepare("SELECT value FROM paper_meta WHERE key = 'live_last_close'").get() as { value: string } | undefined)?.value; } finally { db.close(); } };

let closing = false;
async function runClose() {
  if (closing) return;
  const want = hourKey(Date.now() - 3_600_000);
  if (lastClose() === want) return;
  closing = true;
  try {
    const t0 = Date.now();
    const db = openDb();
    let added = 0;
    try {
      for (const { market } of await krwMarkets()) added += await collect1h(db, market);
      db.prepare("INSERT INTO paper_meta (key, value) VALUES ('data_version_1h', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(new Date().toISOString());
    } finally {
      db.close();
    }
    log(`${want} 1시간봉 수집 +${added} (${Date.now() - t0}ms)`);
    const r = await hourClose();
    log(r.skipped ? `마감 처리 건너뜀: ${r.skipped}` : `마감 ${r.barDate} · 매도 ${r.sells} · 매수 ${r.buys} · 기법 새로 고름 ${r.picks}명 (${r.ms}ms, 마감 후 ${Math.round((Date.now() - Date.parse(want) - 3_600_000) / 1000)}초)`);
    if (!r.skipped && new Date().getUTCHours() === 0) log(`원형 탁자 ${writeRoundTable()}`);
    // 기법 성적은 매수가 끝난 뒤 하루 한 번 (약 3~4분 걸려서 매수를 늦추지 않게) — 그날 고르는 기법은 전날까지의 성적 기준
    const t = refreshTechniqueStats();
    if (t.computed) log(`기법 성적 다시 계산 ${t.ms}ms`);
  } catch (e) {
    log('마감 처리 오류', (e as Error).stack ?? e);
  } finally {
    closing = false;
    resubscribe();
  }
}

// 1분마다: 현재가 저장 · 새 1시간봉이 끝났으면 마감 처리(같은 봉은 한 번만) · 정시마다 평가액 기록
let lastSnap = '';
setInterval(() => {
  const now = new Date();
  if (lastPx.size) { const db = openDb(); try { savePrices(db, lastPx, now.toISOString()); } finally { db.close(); } }
  void runClose();
  const h = hourKey(now.getTime());
  if (h !== lastSnap && now.getUTCMinutes() >= 5) { lastSnap = h; const db = openDb(); try { snapshotEquity(db, now.toISOString()); } finally { db.close(); } }
}, 60_000);
setInterval(() => ws?.readyState === WebSocket.OPEN && ws.send('PING'), 60_000);
setInterval(resubscribe, 5 * 60_000);

log('실시간 매매 엔진 시작 (1시간봉 · 가상 체결 · 주문 없음)');
await runClose();
resubscribe();
