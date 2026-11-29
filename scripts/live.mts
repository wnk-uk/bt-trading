import { spawnSync } from 'node:child_process';
import { openDb } from '../lib/db.mts';
import { dailyClose, onTick, openTpsl, openMarkets, savePrices, snapshotEquity, type LiveTrade } from '../lib/live.mts';
import { refreshTechniqueStats } from '../lib/investors.mts';
import { writeRoundTable } from '../lib/roundtable.mts';

// 실시간 매매 엔진 — 상시 실행 (npm run live). 가상 체결만 하고 주문은 내지 않는다.
//   매일 KST 09:00(UTC 00:00) 직후: 일봉 수집 → 기법 성적 갱신 → 마감 처리(매도·기법 고르기·매수) → 원형 탁자(보고·피드백)
//   장중: 업비트 웹소켓 체결가로 익절·손절 즉시 기록, 현재가 1분마다 저장, 평가액 매시간 기록
const WS_URL = 'wss://api.upbit.com/websocket/v1';
const log = (...a: unknown[]) => console.log(new Date().toISOString(), ...a);

let open: LiveTrade[] = [];
const lastPx = new Map<string, number>();
let ws: WebSocket | null = null;
let subscribed = '';

function reload() {
  const db = openDb();
  try {
    open = openTpsl(db);
    return openMarkets(db);
  } finally {
    db.close();
  }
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

let closing = false;
async function runClose() {
  if (closing) return;
  closing = true;
  try {
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const db = openDb();
    const done = (db.prepare("SELECT value FROM paper_meta WHERE key = 'live_last_close'").get() as { value: string } | undefined)?.value === yesterday;
    db.close();
    if (done) return;
    log('일봉 마감 처리 시작 · 수집');
    const c = spawnSync(process.execPath, ['scripts/collect.mts'], { stdio: 'inherit' });
    if (c.status !== 0) { log('수집 실패', c.status); return; }
    const t = refreshTechniqueStats();
    log(`기법 성적 ${t.computed ? `다시 계산 ${t.ms}ms` : '그대로'}`);
    const r = await dailyClose();
    log(r.skipped ? `마감 처리 건너뜀: ${r.skipped}` : `마감 ${r.barDate} · 매도 ${r.sells} · 매수 ${r.buys} · 기법 고르기 ${r.picks}명 (${r.ms}ms)`);
    if (!r.skipped) log(`원형 탁자 ${writeRoundTable()}`);
  } catch (e) {
    log('마감 처리 오류', (e as Error).stack ?? e);
  } finally {
    closing = false;
    resubscribe();
  }
}

// 1분마다: 현재가 저장 / UTC 자정 직후면 마감 처리 / 정시면 평가액 기록
let lastHour = -1;
setInterval(() => {
  const now = new Date();
  if (lastPx.size) { const db = openDb(); try { savePrices(db, lastPx, now.toISOString()); } finally { db.close(); } }
  if (now.getUTCHours() === 0 && now.getUTCMinutes() >= 1) void runClose(); // 같은 마감은 dailyClose가 한 번만 처리
  if (now.getUTCHours() !== lastHour) { lastHour = now.getUTCHours(); const db = openDb(); try { snapshotEquity(db, now.toISOString()); } finally { db.close(); } }
}, 60_000);
setInterval(() => ws?.readyState === WebSocket.OPEN && ws.send('PING'), 60_000);
setInterval(resubscribe, 5 * 60_000);

log('실시간 매매 엔진 시작 (가상 체결 · 주문 없음)');
await runClose(); // 시작할 때 오늘 마감이 아직 처리 안 됐으면 처리
