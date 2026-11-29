import Link from "next/link";
import { connection } from "next/server";
import { CATALOG, computeLeague, describeTech, exitKindLabel, loadTechniqueStats, signalGroup, type TechniqueStat } from "../../../lib/investors.mts";
import { SIGNAL_GROUPS } from "../../../lib/signals.mts";
import { Chip } from "../../components/ui";
import Term from "../../components/Term";
import { diffClass, pct, pp } from "../../guide/fmt";

// 매매 기법 목록: 매수 신호 × 매도 규칙 × BTC 조건의 모든 조합과 과거 성적 (자금 제한 없이 모든 신호를 샀을 때).
const th = "px-3 py-2.5 text-right font-medium";
const td = "px-3 py-2 text-right";
const thMinor = `${th} hidden md:table-cell`, tdMinor = `${td} hidden md:table-cell`;
const SHOW = 100;
const MIN_N = [0, 30, 100, 300];

const SORTS = {
  win: { label: "전체 승률", get: (t: TechniqueStat) => t.win },
  test: { label: "최근 3개월 승률", get: (t: TechniqueStat) => t.test_win },
  recent: { label: "최근 1개월 승률", get: (t: TechniqueStat) => t.recent_win },
  mean: { label: "거래당 수익", get: (t: TechniqueStat) => t.mean },
} as const;
type SortKey = keyof typeof SORTS;
type SP = { sort?: string; g?: string; x?: string; b?: string; n?: string };

export default async function TechniquesPage({ searchParams }: { searchParams: Promise<SP> }) {
  await connection();
  const sp = await searchParams;
  const stats = loadTechniqueStats();
  if (stats.length === 0) return <p className="text-sm text-muted-foreground">아직 기법 성적이 없습니다. <code>npm run league</code>를 실행하면 계산됩니다 (약 30초).</p>;

  // 지금 이 기법을 고른 투자자들
  const users = new Map<string, number[]>();
  for (const r of computeLeague().rows) if (!r.inv.retired) for (const t of r.now.techs) users.set(t.key, [...(users.get(t.key) ?? []), r.inv.id]);
  const sortKey: SortKey = sp.sort && sp.sort in SORTS ? (sp.sort as SortKey) : "win";
  const minN = MIN_N.includes(Number(sp.n)) ? Number(sp.n) : 30;
  const filtered = stats.filter((t) =>
    t.n >= minN &&
    (!sp.g || signalGroup(t.tech.signal) === sp.g) &&
    (!sp.x || t.tech.exit.kind === sp.x) &&
    (!sp.b || t.tech.btc === sp.b));
  const sorted = filtered.sort((a, b) => (SORTS[sortKey].get(b) ?? -Infinity) - (SORTS[sortKey].get(a) ?? -Infinity));
  const href = (o: Partial<SP>) => {
    const q = new URLSearchParams(Object.entries({ ...sp, ...o }).filter(([, v]) => v) as [string, string][]);
    return `/trading/techniques${q.size ? `?${q}` : ""}`;
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[1.75rem] font-semibold tracking-tight">매매 기법 {CATALOG.length.toLocaleString()}개</h1>
        <p className="mt-2 max-w-[75ch] text-sm text-muted-foreground">
          매매 기법 = <b className="text-foreground">언제 살지</b>(<Link href="/guide" className="underline">차트 신호</Link> 34개) × <b className="text-foreground">언제 팔지</b>(정해진 시간 보유 5가지 · 목표 이익/손절선 25가지 · 20시간선 이탈 1가지) × <b className="text-foreground">BTC 조건</b>(2가지).
          가상 투자자들은 각자의 판단으로 이 중에서 기법을 골라 매매합니다. 신호는 모두 <b className="text-foreground">1시간봉</b>으로 판정합니다(차트 가이드의 &ldquo;20일선&rdquo;은 여기서 20시간선). 아래 성적은 <Term k="sim">과거</Term> 1년 전 종목 1시간봉에서 자금 제한 없이 모든 신호를 샀을 때이고, 수수료·슬리피지를 뺐습니다.
        </p>
      </div>

      <div className="space-y-2 rounded-md border bg-card p-4">
        <Row label="정렬">{(Object.keys(SORTS) as SortKey[]).map((k) => <Chip key={k} size="sm" href={href({ sort: k })} on={k === sortKey}>{SORTS[k].label}</Chip>)}</Row>
        <Row label="매수 신호">
          <Chip size="sm" href={href({ g: undefined })} on={!sp.g}>전체</Chip>
          {SIGNAL_GROUPS.map((g) => <Chip key={g} size="sm" href={href({ g })} on={sp.g === g}>{g}</Chip>)}
        </Row>
        <Row label="매도 방식">
          <Chip size="sm" href={href({ x: undefined })} on={!sp.x}>전체</Chip>
          {(["hold", "tpsl", "ma20"] as const).map((k) => <Chip key={k} size="sm" href={href({ x: k })} on={sp.x === k}>{exitKindLabel[k]}</Chip>)}
        </Row>
        <Row label="BTC 조건">
          <Chip size="sm" href={href({ b: undefined })} on={!sp.b}>전체</Chip>
          <Chip size="sm" href={href({ b: "bull" })} on={sp.b === "bull"}>280일선 위만</Chip>
          <Chip size="sm" href={href({ b: "any" })} on={sp.b === "any"}>상관없이</Chip>
        </Row>
        <Row label="최소 거래 수">{MIN_N.map((n) => <Chip key={n} size="sm" href={href({ n: String(n) })} on={n === minN}>{n ? `${n}건 이상` : "전부"}</Chip>)}</Row>
      </div>

      <section className="space-y-2">
        <p className="text-sm text-muted-foreground">조건에 맞는 기법 {sorted.length.toLocaleString()}개{sorted.length > SHOW ? ` 중 상위 ${SHOW}개` : ""}. 거래 수가 적은 기법은 운으로 승률이 높게 나오기 쉬워서 기본은 30건 이상만 보여줍니다.</p>
        <div className="overflow-x-auto rounded-md border bg-card">
          <table className="tabular w-full text-sm">
            <thead className="border-b border-border text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2.5 text-left font-medium">매매 기법</th>
                <th className={th}><Term k="winrate">전체 승률</Term><div className="font-normal">거래 수</div></th>
                <th className={th}>최근 3개월 승률</th>
                <th className={thMinor}>최근 1개월 승률</th>
                <th className={thMinor}><Term k="expectancy">거래당</Term><div className="font-normal">전체</div></th>
                <th className={thMinor}>지금 고른 투자자</th>
              </tr>
            </thead>
            <tbody>
              {sorted.slice(0, SHOW).map((t) => {
                const d = describeTech(t.tech), user = users.get(t.key);
                return (
                  <tr key={t.key} className="border-b border-border/60 align-top last:border-0">
                    <td className="max-w-[50ch] px-3 py-2 text-xs leading-relaxed text-muted-foreground">
                      <div><span className="text-foreground">살 때</span> <Link href={`/guide/${t.tech.signal}`} className="font-medium text-foreground hover:underline">{d.buy}</Link></div>
                      <div><span className="text-foreground">팔 때</span> {d.sell}</div>
                      <div><span className="text-foreground">조건</span> {d.btc}</div>
                    </td>
                    <td className={td}><b className="font-semibold">{pct(t.win)}</b><div className="text-xs text-muted-foreground">{t.n.toLocaleString()}건</div></td>
                    <td className={td}>{pct(t.test_win)}<div className="text-xs text-muted-foreground">{t.test_n.toLocaleString()}건</div></td>
                    <td className={tdMinor}>{pct(t.recent_win)}<div className="text-xs text-muted-foreground">{t.recent_n.toLocaleString()}건</div></td>
                    <td className={`${tdMinor} ${diffClass(t.mean)}`}>{pp(t.mean, 2)}</td>
                    <td className={tdMinor}>{user ? <span title={user.map((u) => `#${u}`).join(" ")}><Link href={`/trading/${user[0]}`} className="hover:underline">#{user[0]}</Link>{user.length > 1 ? ` 외 ${user.length - 1}명` : ""}</span> : <span className="text-muted-foreground">—</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-muted-foreground">기법을 {CATALOG.length.toLocaleString()}개나 비교하면 우연히 좋아 보이는 기법이 반드시 섞입니다. 전체·최근 3개월·최근 1개월 승률이 모두 비슷하게 높은지 같이 보세요. 실제로 통하는지는 투자자의 실시간 성적으로 판정합니다.</p>
      </section>
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="w-24 shrink-0 text-xs text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}
