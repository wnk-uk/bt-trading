package arena.investor;

import arena.signal.Signals;
import arena.technique.Tech;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Korean words for judgments and techniques in round-table text (same wording as bt lib/investors.mts). */
public final class Labels {
    private Labels() {}

    /** Dimension name and a word per choice, in {@link Judgment#SPACE} order. */
    public static final Map<String, String> DIM = new HashMap<>();
    private static final Map<String, String> VALUE = new HashMap<>();
    private static void d(String dim, String name, Object... pairs) {
        DIM.put(dim, name);
        for (int i = 0; i < pairs.length; i += 2) VALUE.put(dim + "=" + pairs[i], (String) pairs[i + 1]);
    }
    static {
        d("metric", "기법 고르는 기준", "win", "승률", "mean", "거래당 수익", "safe", "수익 플러스 중 승률");
        d("window", "성적 보는 기간", 0, "보관한 전 기간", 90, "최근 3개월", 30, "최근 1개월", 7, "최근 1주");
        d("minTrades", "믿는 최소 거래 수", 30, "30건", 100, "100건");
        d("exit", "매도 방식", "any", "무관", "hold", "정해진 시간 보유만", "tpsl", "목표 이익·손절선만", "ma20", "20시간선 이탈만");
        d("btc", "BTC 조건", "any", "무관", "bull", "BTC 280일선 조건 있는 기법만");
        d("topK", "동시에 쓰는 기법 수", 1, "1개", 3, "3개");
        d("every", "기법 다시 고르는 주기", 1, "매일", 7, "매주");
        d("recency", "최근 성적 반영", "flat", "안 함", "recent", "더 중시");
        d("stable", "꺾이는 기법", "no", "그대로 씀", "yes", "제외");
        d("memory", "최근 손해 본 기법", "no", "그대로 씀", "yes", "제외");
        d("liq", "종목 거래대금", "any", "무관", "big", "100억 이상만", "small", "50억 미만만");
        d("pumped", "24시간 15%+ 급등 종목", "ok", "삼", "avoid", "안 삼");
        d("hours", "매수 시간대", "all", "종일", "day", "낮(09~21시)", "night", "밤(21~09시)");
        d("btcTrend", "BTC 24시간 −3% 이하일 때", "any", "그대로 삼", "notDown", "쉼");
        d("confirm", "다른 신호 확인", "no", "안 함", "yes", "같이 떠야 삼");
        d("slots", "최대 보유 종목", 3, "3종목", 5, "5종목", 10, "10종목");
        d("pause", "계좌 −10%일 때", "no", "계속 삼", "yes", "쉼");
        d("entry", "매수 시점", "now", "마감 직후 바로", "dip", "−1% 눌림 기다림", "breakout", "+0.5% 돌파 확인");
        d("trail", "이익 지키기", "no", "안 함", "yes", "+3% 넘으면 고점 −3%에 매도");
    }

    public static String value(String dim, Object v) { return VALUE.getOrDefault(dim + "=" + v, String.valueOf(v)); }

    /** How the investor ranks techniques, e.g. "최근 1개월 승률, 거래 30건 이상, 목표 이익·손절선만". */
    public static String criteria(Judgment j) {
        List<String> p = new ArrayList<>(List.of(value("window", j.window()) + " " + value("metric", j.metric()), "거래 " + j.minTrades() + "건 이상"));
        if (!j.exit().equals("any")) p.add(value("exit", j.exit()));
        if (j.btc().equals("bull")) p.add(value("btc", j.btc()));
        if (j.stable().equals("yes")) p.add("꺾이는 기법 제외");
        return String.join(", ", p);
    }

    private static final Map<String, String> SIGNAL = new HashMap<>();
    static { for (Signals.Signal s : Signals.ALL) SIGNAL.put(s.key(), s.name()); }
    private static final Map<String, Tech> TECH = new HashMap<>();
    static { for (Tech t : Tech.CATALOG) TECH.put(t.key(), t); }

    /** bt shortTech: "박스권 상단 돌파 · +5% / −3% · BTC 무관". Unknown keys come back as they are. */
    public static String tech(String key) {
        Tech t = TECH.get(key);
        if (t == null) return key;
        String sell = switch (t.exit()) {
            case Tech.Hold h -> h.hours() + "시간 보유";
            case Tech.TpSl s -> "+" + pct(s.tp()) + " / −" + pct(s.sl());
            case Tech.Ma20 m -> "20시간선 이탈 매도";
        };
        return SIGNAL.getOrDefault(t.signal(), t.signal()) + " · " + sell + " · " + (t.bullOnly() ? "BTC 280일선 위만" : "BTC 무관");
    }

    private static String pct(double x) {
        double v = x * 100;
        return (v == Math.rint(v) ? String.valueOf((long) v) : String.valueOf(v)) + "%";
    }
}
