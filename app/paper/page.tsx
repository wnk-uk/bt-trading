import { redirect } from "next/navigation";

// 가상매매 화면은 삭제 (2026-11-29). 실시간 가상매매 기록은 매매 히스토리의 '실시간' 필터로 본다. 예전 링크 호환.
export default function PaperPage() {
  redirect("/stats/records?src=live");
}
