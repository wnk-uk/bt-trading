"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { addSelection, endSelection } from "../../lib/real.mts";
import { setLeagueStart } from "../../lib/investors.mts";

const todayKst = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);

export async function saveLeagueStart(form: FormData) {
  const date = String(form.get("start") ?? "");
  if (date < todayKst()) redirect(`/trading/config?err=${encodeURIComponent("오늘 이전 날짜는 고를 수 없습니다")}`);
  try {
    setLeagueStart(date);
  } catch (e) {
    redirect(`/trading/config?err=${encodeURIComponent((e as Error).message)}`);
  }
  revalidatePath("/trading", "layout");
  redirect("/trading/config?ok=1");
}

export async function selectInvestor(form: FormData) {
  const id = Number(form.get("investor"));
  const amount = Number(String(form.get("amount") ?? "").replace(/[^0-9]/g, ""));
  const note = String(form.get("note") ?? "").trim() || null;
  try {
    addSelection(id, amount, note);
  } catch (e) {
    redirect(`/trading/${id}?err=${encodeURIComponent((e as Error).message)}`);
  }
  revalidatePath("/trading/selected");
  redirect("/trading/selected");
}

export async function unselect(form: FormData) {
  endSelection(Number(form.get("selection")));
  revalidatePath("/trading/selected");
}
