import Link from "next/link";
import { GLOSSARY } from "../../../lib/glossary.mts";

export default function TermsPage() {
  return (
    <div className="space-y-8">
      <div>
        <div className="text-sm text-muted-foreground"><Link href="/guide" className="hover:underline">차트 가이드</Link> / 용어 사전</div>
        <h1 className="mt-1 text-[1.75rem] font-semibold tracking-tight">용어 사전</h1>
        <p className="mt-1 max-w-[72ch] text-sm text-muted-foreground">화면에 나오는 매매·차트 용어를 쉬운 말로 풀었습니다. 다른 화면에서 점선 밑줄이 있는 말에 마우스를 올리면 뜻이 뜨고, 누르면 여기로 옵니다.</p>
      </div>
      {GLOSSARY.map((g) => (
        <section key={g.title} className="space-y-2">
          <h2 className="text-lg font-semibold tracking-tight">{g.title}</h2>
          <dl className="divide-y divide-border rounded-md border bg-card">
            {g.terms.map((t) => (
              <div key={t.key} id={t.key} className="grid scroll-mt-20 gap-1 px-4 py-3 target:bg-info-soft sm:grid-cols-[12rem_1fr] sm:gap-4">
                <dt className="font-semibold">{t.term}{t.aka && <div className="text-xs font-normal text-muted-foreground">{t.aka}</div>}</dt>
                <dd className="text-sm text-muted-foreground">{t.desc}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}
