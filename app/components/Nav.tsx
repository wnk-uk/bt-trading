"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

const ITEMS = [
  { href: "/history", label: "매매 히스토리", match: ["/history", "/trade"] },
  { href: "/stats", label: "통계", match: ["/stats"] },
  { href: "/guide", label: "차트 가이드", match: ["/guide"] },
];

export default function Nav() {
  const path = usePathname();
  return (
    <nav className="flex items-stretch gap-1 sm:gap-2">
      {ITEMS.map((it) => {
        const on = it.match.some((m) => path.startsWith(m));
        return (
          <Link
            key={it.href}
            href={it.href}
            aria-current={on ? "page" : undefined}
            className={cn(
              "-mb-px flex items-center border-b-2 px-2 text-sm font-medium whitespace-nowrap transition-colors sm:px-3",
              on ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {it.label}
          </Link>
        );
      })}
    </nav>
  );
}
