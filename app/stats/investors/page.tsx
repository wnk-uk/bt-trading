import { redirect } from "next/navigation";

// 트레이딩 메뉴로 이동 (2026-11-30). 예전 링크 호환용.
export default function Old() {
  redirect("/trading");
}
