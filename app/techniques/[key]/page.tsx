import { redirect } from "next/navigation";

// '매매 기법' 메뉴는 '매매 히스토리'로 바뀜 (2026-11-28). 예전 링크 호환: 기법 필터를 건 히스토리로.
export default async function TechniquePage({ params }: PageProps<"/techniques/[key]">) {
  const { key } = await params;
  redirect(`/stats/records?t=${encodeURIComponent(key)}`);
}
