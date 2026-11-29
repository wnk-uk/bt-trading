import Link from "next/link";
import { TERMS } from "../../lib/glossary.mts";

/** 어려운 용어: 점선 밑줄 + 마우스를 올리면 뜻, 누르면 용어 사전으로. */
export default function Term({ k, children }: { k: string; children?: React.ReactNode }) {
  const t = TERMS.get(k);
  if (!t) throw new Error(`용어 사전에 없는 용어: ${k}`);
  return (
    <Link href={`/guide/terms#${k}`} title={`${t.term}: ${t.desc}`} className="cursor-help underline decoration-dotted decoration-muted-foreground/70 underline-offset-[3px] hover:decoration-foreground">
      {children ?? t.term}
    </Link>
  );
}
