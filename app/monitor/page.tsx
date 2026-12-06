import type { Metadata } from "next";
import Monitor from "./Monitor";

export const metadata: Metadata = { title: "운영 모니터 · BT" };

// 운영 모니터 (2026-12-06): arena(Java) 시스템 상태. 데이터는 브라우저가 arena API(127.0.0.1:8080, SSE 3초)에서 직접 받는다.
export default function MonitorPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[1.75rem] font-semibold tracking-tight">운영 모니터</h1>
        <p className="mt-1 max-w-[75ch] text-sm text-muted-foreground">
          새로 옮기는 중인 Java 시스템(arena)이 잘 돌고 있는지 보는 화면입니다 — 시세 수집, 저장, 투자자 리그(가상 체결, 실제 주문 없음), 로컬 LLM, 컴퓨터 자원.
          3초마다 자동으로 바뀝니다. arena가 이 PC에서만 열려 있어서 다른 기기에서는 보이지 않습니다.
        </p>
      </div>
      <Monitor />
    </div>
  );
}
