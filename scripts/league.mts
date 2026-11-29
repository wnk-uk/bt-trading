import { runLeague, computeLeague, refreshTechniqueStats, saveDailyRanks, CATALOG } from '../lib/investors.mts';

// 가상 투자자 리그: 매일 수집 직후 실행 (npm run daily).
//   ① 매매 기법 목록 과거 성적 갱신 ② 첫 실행이면 1세대 생성, 28일마다 선발·교체 ③ 투자자 계좌 계산 + 오늘 순위 기록
const t = refreshTechniqueStats();
console.log(`매매 기법 ${CATALOG.length}개 성적 ${t.computed ? `다시 계산 (${t.ms}ms)` : '그대로 (데이터 같음)'}`);
const r = runLeague();
const msg = { seeded: '1세대 생성', evolved: `${r.generation}세대로 교체 (탈락 ${r.retired} · 새로 ${r.born})`, wait: `${r.generation}세대 진행 중` }[r.action];
const t0 = Date.now();
const { rows, asOf } = computeLeague();
saveDailyRanks(rows, asOf);
const active = rows.filter((x) => !x.inv.retired);
const passed = active.filter((x) => x.passed);
console.log(`투자자 리그 ${asOf} · ${msg} · 활동 ${active.length}명 · 최종 후보 ${passed.length}명 · 다음 선발 ${r.next ?? '—'} · 순위 기록 (${Date.now() - t0}ms)`);
for (const x of passed) console.log(`  최종 후보 #${x.inv.id} 계좌 ${Math.round(x.live.equity).toLocaleString()}원 (${(x.live.ret * 100).toFixed(1)}%) · ${x.live.closed.n}건 승률 ${(x.live.closed.win * 100).toFixed(1)}%`);
