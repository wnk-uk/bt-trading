import { redirect } from "next/navigation";

// 화면은 매매 히스토리 하나로 관리 (2026-11-29). 스크리너 삭제.
export default function Home() {
  redirect("/history");
}
