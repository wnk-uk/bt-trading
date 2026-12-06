import type { Metadata } from "next";
import Link from "next/link";
import { IBM_Plex_Sans_KR } from "next/font/google";
import "./globals.css";
import Nav from "./components/Nav";

// 한글·숫자 모두 한 가족. 한글 글리프는 unicode-range로 필요한 만큼만 받는다.
const plex = IBM_Plex_Sans_KR({
  variable: "--font-plex",
  weight: ["400", "500", "600", "700"],
  subsets: ["latin"],
  preload: false,
});

export const metadata: Metadata = {
  title: "BT",
  description: "업비트 원화마켓 분석 · 자동매매",
  robots: { index: false, follow: false, nocache: true },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="ko"
      className={`${plex.variable} h-full antialiased`}
    >
      <body className="flex min-h-full flex-col">
        <header className="sticky top-0 z-30 border-b bg-card/95 backdrop-blur">
          <div className="mx-auto flex w-full max-w-7xl items-stretch gap-5 px-4 sm:gap-8 sm:px-6">
            <Link href="/trading" aria-label="BT 홈" className="flex items-center gap-2 py-3 font-bold tracking-tight">
              <span aria-hidden className="grid size-6 place-items-center rounded-sm bg-primary text-[0.7rem] text-primary-foreground">BT</span>
            </Link>
            <Nav />
            {/* arena(Java) 운영 모니터: 같은 PC에서만 열림(127.0.0.1에만 열려 있음) */}
            <a href="http://127.0.0.1:8080" target="_blank" rel="noopener noreferrer" title="arena 운영 모니터 (수집기·DB·투자자 리그 상태, 새 탭)"
              className="ml-auto hidden items-center gap-1 text-sm whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground sm:flex">
              운영 모니터<span aria-hidden className="text-xs">↗</span>
            </a>
          </div>
        </header>
        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 sm:py-8">{children}</main>
        <footer className="mx-auto w-full max-w-7xl border-t px-4 py-6 text-xs leading-relaxed text-muted-foreground sm:px-6">
          업비트 공개 시세로 지표를 계산·표시하는 <b>투자 참고용 도구</b>이며 매매 권유가 아닙니다. 과거 결과는 회귀분석용이며 상장폐지 코인은 시세를 받을 수 없어 <b>생존종목 기준</b>입니다.
          모든 투자 판단과 책임은 이용자 본인에게 있습니다.
          <div className="mt-2"><a href="http://127.0.0.1:8080" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-foreground">arena 운영 모니터 ↗</a> — 수집기·DB·투자자 리그 상태 (이 PC에서만 열림)</div>
        </footer>
      </body>
    </html>
  );
}
