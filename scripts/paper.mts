import { runPaper } from '../lib/paper.mts';

// 실시간 가상매매 1회 실행 (npm run collect 직후). 매일 KST 09:00 이후 실행.
const r = runPaper();
console.log(
  `가상매매 ${r.asOf} 종가 기준 · 진입 체결 ${r.filledEntries} · 청산 체결 ${r.filledExits} · ` +
    (r.skipped ? '신호: 이미 처리한 날 (건너뜀)' : `새 진입 신호 ${r.newEntries} · 새 청산 신호 ${r.newExits}`),
);
