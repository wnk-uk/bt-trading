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
    <nav className="flex items-center gap-1">
      {ITEMS.map((it) => {
        const on = it.match.some((m) => path.startsWith(m));
        return (
          <Link
            key={it.href}
            href={it.href}
            className={cn(
              "rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
              on ? "bg-secondary text-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
          >
            {it.label}
          </Link>
        );
      })}
    </nav>
  );
}
