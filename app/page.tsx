import { redirect } from "next/navigation";

// 첫 화면 = 트레이딩 (2026-11-30).
export default function Home() {
  redirect("/trading");
}
