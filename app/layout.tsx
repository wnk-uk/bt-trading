import type { Metadata } from "next";
import Link from "next/link";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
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
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col bg-zinc-50 text-zinc-900 dark:bg-black dark:text-zinc-100">
        <header className="border-b border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
          <nav className="mx-auto flex w-full max-w-6xl items-center gap-6 px-4 py-3 sm:px-6">
            <Link href="/" className="text-lg font-bold tracking-tight">BT</Link>
            <Link href="/" className="text-sm text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100">스크리너</Link>
            <Link href="/history" className="text-sm text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100">매매 히스토리</Link>
            <Link href="/paper" className="text-sm text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100">가상매매</Link>
            <Link href="/coin/KRW-BTC" className="text-sm text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100">비트코인</Link>
          </nav>
        </header>
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 sm:py-8">{children}</main>
        <footer className="mx-auto w-full max-w-6xl px-4 py-6 text-[11px] leading-relaxed text-zinc-400 sm:px-6">
          업비트 공개 시세로 지표를 계산·표시하는 <b>투자 참고용 도구</b>이며 매매 권유가 아닙니다. 추세·국면 표시는 아직
          검증되지 않은 참고 정보입니다(VALIDATION.md). 상장폐지 코인은 시세를 받을 수 없어 데이터가 <b>생존종목 기준</b>입니다.
          모든 투자 판단과 책임은 이용자 본인에게 있습니다.
        </footer>
      </body>
    </html>
  );
}
