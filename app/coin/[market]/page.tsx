import { redirect } from "next/navigation";

// 종목 차트 화면은 삭제 (2026-11-29). 종목 필터를 건 매매 히스토리로. 예전 링크 호환.
export default async function CoinPage({ params }: PageProps<"/coin/[market]">) {
  const { market } = await params;
  redirect(`/stats/records?m=${encodeURIComponent(market)}`);
}
