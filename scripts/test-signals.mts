import assert from 'node:assert/strict';
import { openDb, getBars } from '../lib/db.mts';
import { prepare } from '../lib/strategy.mts';
import { ctxOf, SIGNALS } from '../lib/signals.mts';
import { buildScenario } from '../lib/scenarios.mts';

// 차트 신호 미래 데이터 누출 테스트: t일까지 자른 데이터로 판정한 신호 = 전체 데이터로 판정한 t일 신호.
// (지표 배열과 레벨 가격까지 같아야 함 → 신호가 t+1 이후 봉을 보지 않는다는 뜻)
const db = openDb();
const markets = ['KRW-BTC', 'KRW-ETH', 'KRW-XRP', 'KRW-DOGE', 'KRW-SOL', 'KRW-ARDR'];
let checks = 0, fired = 0;
for (const m of markets) {
  const bars = getBars(db, m);
  const full = ctxOf(prepare(m, bars));
  // 앞부분 + 무작위 지점들 (고정 시드)
  const cuts = new Set<number>();
  for (let k = 0; k < 300; k++) cuts.add(30 + Math.floor(((k * 7919) % 1000) / 1000 * (bars.length - 31)));
  for (const cut of cuts) {
    const i = cut - 1;
    const part = ctxOf(prepare(m, bars.slice(0, cut)));
    for (const sg of SIGNALS) {
      const a = sg.detect(full, i), b = sg.detect(part, i);
      assert.equal(a, b, `${m} ${bars[i].date} ${sg.key}: 전체=${a} 자른=${b}`);
      if (a) {
        fired++;
        if (sg.levels) assert.deepEqual(sg.levels(full, i), sg.levels(part, i), `${m} ${bars[i].date} ${sg.key} 레벨`);
        if (sg.zones) assert.deepEqual(sg.zones(full, i), sg.zones(part, i), `${m} ${bars[i].date} ${sg.key} 구간`);
        if (sg.segments) assert.deepEqual(sg.segments(full, i), sg.segments(part, i), `${m} ${bars[i].date} ${sg.key} 추세선`);
      }
      checks++;
    }
  }
}
db.close();
assert.ok(fired > 0, '신호가 하나도 판정되지 않음 — 테스트가 의미 없음');
console.log(`OK: ${checks.toLocaleString()}회 비교 (신호 발생 ${fired}건) — 미래 데이터 누출 없음`);

// 차트 가이드 시나리오 그림이 실제 판정 규칙으로 신호를 내는지 (그림 = 규칙)
for (const sg of SIGNALS) {
  const sc = buildScenario(sg.key);
  assert.ok(sc, `${sg.key}: 시나리오 그림 없음`);
  assert.ok(sc.signalAt != null, `${sg.key}: 시나리오 그림에서 신호가 판정되지 않음`);
  assert.ok(sc.signalAt >= sc.show[0] && sc.signalAt <= sc.show[1], `${sg.key}: 신호가 그림 범위 밖`);
}
console.log(`OK: 시나리오 그림 ${SIGNALS.length}개 모두 실제 규칙으로 신호 판정됨`);
