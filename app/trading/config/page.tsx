import { connection } from "next/server";
import { computeLeague, liveStartOf, nextSelection, readLeagueStart, CAPITAL, GEN_DAYS, MIN_ORDER, PASS_DAYS, PASS_TRADES, SELECT_MIN_TRADES, SLOTS } from "../../../lib/investors.mts";
import { krw } from "../../components/ui";
import { saveLeagueStart } from "../actions";

const won = (v: number) => `${krw(v)}원`;
const todayKst = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);

export default async function ConfigPage({ searchParams }: { searchParams: Promise<{ err?: string; ok?: string }> }) {
  await connection();
  const sp = await searchParams;
  const leagueStart = readLeagueStart();
  const { rows, asOf } = computeLeague();
  const active = rows.filter((x) => !x.inv.retired);
  const generation = Math.max(0, ...rows.map((x) => x.inv.generation));
  const genBorn = active.find((x) => x.inv.generation === generation)?.inv.born ?? asOf;
  const start = liveStartOf(genBorn, leagueStart);

  return (
    <div className="max-w-3xl space-y-8">
      <div>
        <h1 className="text-[1.75rem] font-semibold tracking-tight">트레이딩 설정</h1>
        <p className="mt-1 text-sm text-muted-foreground">가상 투자자들은 <b className="text-foreground">매매 시작일부터 새로 나오는 시세로만</b> 매매합니다. 그 전 데이터로 계산한 과거 성적은 투자자를 고를 때 보는 참고 자료입니다.</p>
      </div>

      <section className="rounded-md border bg-card px-4 py-4 sm:px-6">
        <h2 className="font-semibold">매매 시작일</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          지금: <b className="text-foreground">{start}</b>{leagueStart ? " (설정값)" : " (기본값 = 투자자가 생긴 다음 날)"} · 다음 선발 {nextSelection(genBorn, leagueStart)} · 데이터 기준일 {asOf}
        </p>
        <form action={saveLeagueStart} className="mt-3 flex flex-wrap items-end gap-2">
          <label className="text-xs text-muted-foreground">새 시작일
            <input type="date" name="start" min={todayKst()} defaultValue={todayKst()} required className="mt-1 block rounded-sm border bg-background px-2 py-1.5 text-sm text-foreground" />
          </label>
          <button className="rounded-sm bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90">저장</button>
        </form>
        <ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-muted-foreground">
          <li>시작일을 바꾸면 모든 투자자의 계좌가 {won(CAPITAL)}으로 다시 시작합니다 (그 전 실시간 거래는 성적에서 빠짐).</li>
          <li>시작일 신호는 그 전날 종가로 판정한 것부터 씁니다 — 시작일 시가에 첫 매수가 가능합니다.</li>
          <li>오늘 이전 날짜는 고를 수 없습니다. 이미 알려진 시세로 시작하면 &ldquo;새로 나온 시세로만&rdquo;이라는 원칙이 깨지기 때문입니다.</li>
          <li>다음 선발일은 시작일 + {GEN_DAYS}일로 다시 정해집니다.</li>
        </ul>
        {sp.ok && <p className="mt-2 text-sm text-info">저장했습니다.</p>}
        {sp.err && <p className="mt-2 text-sm text-down">{sp.err}</p>}
      </section>

      <section className="rounded-md border bg-card px-4 py-4 sm:px-6">
        <h2 className="font-semibold">현재 규칙 <span className="text-sm font-normal text-muted-foreground">· 바꾸려면 말씀해 주세요 (코드 `lib/investors.mts`)</span></h2>
        <dl className="mt-2 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[12rem_1fr]">
          <dt className="text-muted-foreground">투자자 1인당 시작 금액</dt><dd>{won(CAPITAL)}</dd>
          <dt className="text-muted-foreground">동시 보유 최대</dt><dd>{SLOTS}종목 (한 종목에 계좌의 1/{SLOTS}까지)</dd>
          <dt className="text-muted-foreground">최소 주문 금액</dt><dd>{won(MIN_ORDER)}</dd>
          <dt className="text-muted-foreground">선발 주기</dt><dd>{GEN_DAYS}일 (실시간 거래 {SELECT_MIN_TRADES}건 이상 끝난 투자자만 대상)</dd>
          <dt className="text-muted-foreground">최종 후보 기준</dt><dd>실시간 {PASS_DAYS}일 · {PASS_TRADES}건 이상 + 계좌·거래당 수익 플러스</dd>
        </dl>
      </section>
    </div>
  );
}
