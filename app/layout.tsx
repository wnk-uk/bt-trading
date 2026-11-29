import type { Metadata } from "next";
import Link from "next/link";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import Nav from "./components/Nav";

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
      <body className="flex min-h-full flex-col">
        <header className="sticky top-0 z-30 border-b bg-card/90 backdrop-blur">
          <div className="mx-auto flex w-full max-w-7xl items-center gap-6 px-4 py-2.5 sm:px-6">
            <Link href="/history" className="text-lg font-bold tracking-tight">BT</Link>
            <Nav />
          </div>
        </header>
        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 sm:py-8">{children}</main>
        <footer className="mx-auto w-full max-w-7xl px-4 py-6 text-xs leading-relaxed text-muted-foreground sm:px-6">
          업비트 공개 시세로 지표를 계산·표시하는 <b>투자 참고용 도구</b>이며 매매 권유가 아닙니다. 과거 결과는 회귀분석용이며 상장폐지 코인은 시세를 받을 수 없어 <b>생존종목 기준</b>입니다.
          모든 투자 판단과 책임은 이용자 본인에게 있습니다.
        </footer>
      </body>
    </html>
  );
}
