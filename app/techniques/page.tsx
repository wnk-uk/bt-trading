import { redirect } from "next/navigation";

// '매매 기법' 메뉴는 '매매 히스토리'로 바뀜 (2026-11-28). 예전 링크 호환.
export default function TechniquesPage() {
  redirect("/stats/records");
}
