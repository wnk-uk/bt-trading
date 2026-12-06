"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

// 메뉴: 큰 메뉴에 마우스를 올리면(키보드는 포커스) 하위 메뉴가 드롭다운으로 열린다. 큰 메뉴를 누르면 첫 하위 메뉴로 이동.
// 드롭다운은 첫 메뉴만 왼쪽 기준, 나머지는 오른쪽 기준 — 숨겨진 드롭다운도 폭을 차지해서 왼쪽 기준이면 좁은 화면에서 페이지가 넓어진다.
type Child = { href: string; label: string; desc?: string; match?: (p: string) => boolean };
type Item = { href: string; label: string; match: string[]; children?: Child[] };
const ITEMS: Item[] = [
  { href: "/trading", label: "트레이딩", match: ["/trading", "/investors"], children: [
    { href: "/trading", label: "투자자 선별", desc: "투자자 순위·계좌 성적 보고 고르기", match: (p) => p === "/trading" || /^\/trading\/\d+/.test(p) },
    { href: "/trading/roundtable", label: "원형 탁자", desc: "매일 투자자 보고 · 서로 피드백" },
    { href: "/trading/selected", label: "선별 투자자 관리", desc: "고른 투자자와 맡길 금액" },
    { href: "/trading/techniques", label: "매매 기법 목록", desc: "투자자가 고를 수 있는 기법 전체" },
    { href: "/trading/config", label: "설정", desc: "매매 시작일 · 현재 규칙" },
  ] },
  { href: "/history", label: "매매 히스토리", match: ["/history"] },
  { href: "/stats", label: "통계", match: ["/stats", "/trade"], children: [
    { href: "/stats", label: "요약", desc: "투자자 리그 실시간 성적", match: (p) => p === "/stats" },
    { href: "/stats/records", label: "체결 기록", desc: "모든 투자자의 실시간 체결", match: (p) => p.startsWith("/stats/records") || p.startsWith("/trade") },
  ] },
  { href: "/guide", label: "차트 가이드", match: ["/guide"], children: [
    { href: "/guide", label: "차트 신호", desc: "신호 34개 설명·과거 결과", match: (p) => p.startsWith("/guide") && !p.startsWith("/guide/terms") },
    { href: "/guide/terms", label: "용어 사전", desc: "어려운 말 쉽게 풀이" },
  ] },
];

export default function Nav() {
  const path = usePathname();
  return (
    <nav className="flex items-stretch gap-1 sm:gap-2">
      {ITEMS.map((it, k) => {
        const on = it.match.some((m) => path.startsWith(m));
        return (
          <div key={it.href} className="group relative flex items-stretch">
            <Link
              href={it.href}
              aria-current={on ? "page" : undefined}
              aria-haspopup={it.children ? "menu" : undefined}
              className={cn(
                "-mb-px flex items-center border-b-2 px-2 text-sm font-medium whitespace-nowrap transition-colors sm:px-3",
                on ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {it.label}
              {it.children && <span aria-hidden className="ml-1 text-[0.6rem] opacity-60">▾</span>}
            </Link>
            {it.children && (
              <div className={cn("invisible absolute top-full z-40 pt-1 opacity-0 transition-opacity group-focus-within:visible group-focus-within:opacity-100 group-hover:visible group-hover:opacity-100", k === 0 ? "left-0" : "right-0")}>
                <ul role="menu" className="w-64 rounded-md border bg-card p-1 shadow-lg">
                  {it.children.map((c) => {
                    const here = c.match ? c.match(path) : path.startsWith(c.href);
                    return (
                      <li key={c.href} role="none">
                        <Link role="menuitem" href={c.href} aria-current={here ? "page" : undefined}
                          className={cn("block rounded-sm px-3 py-2 hover:bg-muted", here && "bg-muted")}>
                          <div className="text-sm font-medium text-foreground">{c.label}</div>
                          {c.desc && <div className="text-xs text-muted-foreground">{c.desc}</div>}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
        );
      })}
    </nav>
  );
}
