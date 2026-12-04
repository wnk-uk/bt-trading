package arena.signal;

import java.util.List;
import java.util.function.BiPredicate;

import static arena.signal.Indicators.ok;

/**
 * The 34 chart signals of bt (lib/signals.mts), same keys, order and rules. Each detector judges bar i from bars
 * 0..i only (bt test:signals and {@code SignalsTest} check this). Display texts (rule/read/traps, chart levels)
 * stay in bt's chart guide; only the names are kept here.
 */
public final class Signals {
    private Signals() {}

    public record Signal(String key, String name, BiPredicate<SignalContext, Integer> detect) {
        /** Bar 0 has no previous bar; bt starts detection at 1 as well. */
        public boolean at(SignalContext x, int i) { return i >= 1 && i < x.size() && detect.test(x, i); }
    }

    // ── helpers (bt maxOf/minOf/avgOf/argMin/argMax) ──
    static double maxOf(double[] a, int from, int to) { double m = Double.NEGATIVE_INFINITY; for (int j = Math.max(0, from); j <= to; j++) m = Math.max(m, a[j]); return m; }
    static double minOf(double[] a, int from, int to) { double m = Double.POSITIVE_INFINITY; for (int j = Math.max(0, from); j <= to; j++) m = Math.min(m, a[j]); return m; }
    static double avg(double[] a, int from, int to) { double s = 0; for (int j = from; j <= to; j++) s += a[j]; return s / (to - from + 1); }
    static double avgBody(SignalContext x, int from, int to) { double s = 0; for (int j = from; j <= to; j++) s += Math.abs(x.c[j] - x.o[j]); return s / (to - from + 1); }
    static int argMin(double[] a, int from, int to) { int k = from; for (int j = from; j <= to; j++) if (a[j] < a[k]) k = j; return k; }
    static int argMax(double[] a, int from, int to) { int k = from; for (int j = from; j <= to; j++) if (a[j] > a[k]) k = j; return k; }
    static double body(SignalContext x, int j) { return Math.abs(x.c[j] - x.o[j]); }
    static boolean bull(SignalContext x, int j) { return x.c[j] > x.o[j]; }
    static boolean bear(SignalContext x, int j) { return x.c[j] < x.o[j]; }
    static boolean downtrend(SignalContext x, int j) { return ok(x.sma20[j]) && x.c[j] < x.sma20[j]; }

    /** Double bottom (W): two lows ≥8 bars apart within the last 45, ≤3% apart; neckline = highest high between. Returns neckline or NaN. */
    static double doubleBottomNeck(SignalContext x, int i) {
        if (i < 46) return Double.NaN;
        int a = argMin(x.l, i - 45, i - 2), b = -1;
        for (int j = i - 45; j <= i - 2; j++) if (Math.abs(j - a) >= 8 && (b < 0 || x.l[j] < x.l[b])) b = j;
        if (b < 0) return Double.NaN;
        int p = Math.min(a, b), q = Math.max(a, b);
        if (Math.abs(x.l[b] - x.l[a]) / x.l[a] > 0.03) return Double.NaN;
        double neck = x.h[argMax(x.h, p + 1, q - 1)];
        if (neck < x.l[a] * 1.08) return Double.NaN;
        if (q + 1 <= i - 1 && maxOf(x.h, q + 1, i - 1) > neck) return Double.NaN;
        return neck;
    }

    /** Triangle: last 30 bars split 15/15, lower highs and higher lows, back range ≤ 60% of front. Returns top or NaN. */
    static double triangleTop(SignalContext x, int i) {
        if (i < 31) return Double.NaN;
        int f0 = i - 30, f1 = i - 16, b0 = i - 15, b1 = i - 1;
        int fh = argMax(x.h, f0, f1), bh = argMax(x.h, b0, b1), fl = argMin(x.l, f0, f1), bl = argMin(x.l, b0, b1);
        if (!(x.h[bh] < x.h[fh] && x.l[bl] > x.l[fl])) return Double.NaN;
        if (x.h[bh] - x.l[bl] > (x.h[fh] - x.l[fl]) * 0.6) return Double.NaN;
        return x.h[bh];
    }

    /** Bull flag: pole +30% (low of bars 25..8 back → high of last 10), then ≥3 quiet bars (range ≤12%, ≥ top×0.85). Returns flag high or NaN. */
    static double flagHigh(SignalContext x, int i) {
        if (i < 26) return Double.NaN;
        double poleLo = minOf(x.l, i - 25, i - 8);
        int topIdx = argMax(x.h, i - 10, i - 1);
        double top = x.h[topIdx];
        if (top / poleLo < 1.3) return Double.NaN;
        if (topIdx > i - 4) return Double.NaN;
        double fh = maxOf(x.h, topIdx + 1, i - 1), fl = minOf(x.l, topIdx + 1, i - 1);
        if ((fh - fl) / fl > 0.12 || fl < top * 0.85) return Double.NaN;
        return fh;
    }

    static boolean rsiDiv(SignalContext x, int i) {
        if (i < 31) return false;
        int a = argMin(x.l, i - 30, i - 5);
        if (!ok(x.rsi14[a]) || !ok(x.rsi14[i]) || x.rsi14[a] >= 35) return false;
        return x.l[i] <= x.l[a] && x.rsi14[i] >= x.rsi14[a] + 5;
    }

    static double cloudTop(SignalContext x, int j) { return !ok(x.spanA[j]) || !ok(x.spanB[j]) ? Double.NaN : Math.max(x.spanA[j], x.spanB[j]); }

    static boolean fibRetrace(SignalContext x, int i) {
        if (i < 61) return false;
        int hIdx = i - 60;
        for (int j = i - 60; j <= i - 1; j++) if (x.h[j] >= x.h[hIdx]) hIdx = j;
        if (hIdx <= i - 60) return false;
        double H = x.h[hIdx], L = minOf(x.l, i - 60, hIdx - 1);
        if ((H - L) / L < 0.3) return false;
        double f50 = H - (H - L) * 0.5, f618 = H - (H - L) * 0.618, f786 = H - (H - L) * 0.786;
        return x.l[i] <= f50 && minOf(x.l, hIdx + 1, i) >= f786 && x.c[i] > x.o[i] && x.c[i] >= f618;
    }

    static boolean aligned(SignalContext x, int k) {
        return ok(x.sma200[k]) && x.c[k] > x.sma20[k] && x.sma20[k] > x.sma50[k] && x.sma50[k] > x.sma200[k];
    }

    public static final List<Signal> ALL = List.of(
            new Signal("ma20-cross", "20일선 상향 돌파", (x, i) -> ok(x.sma20[i - 1]) && ok(x.sma20[i]) && x.c[i - 1] < x.sma20[i - 1] && x.c[i] > x.sma20[i]),
            new Signal("golden-20-50", "골든크로스 (20/50일)", (x, i) -> ok(x.sma50[i - 1]) && x.sma20[i - 1] <= x.sma50[i - 1] && x.sma20[i] > x.sma50[i]),
            new Signal("golden-50-200", "골든크로스 (50/200일)", (x, i) -> ok(x.sma200[i - 1]) && x.sma50[i - 1] <= x.sma200[i - 1] && x.sma50[i] > x.sma200[i]),
            new Signal("ma-aligned", "정배열 시작", (x, i) -> aligned(x, i) && !aligned(x, i - 1)),
            new Signal("ma20-pullback", "상승 중 20일선 눌림 지지", (x, i) -> {
                if (i < 5) return false;
                double a = x.sma20[i], b = x.sma50[i], a5 = x.sma20[i - 5], a1 = x.sma20[i - 1];
                return ok(a) && ok(b) && ok(a5) && ok(a1) && a > b && a > a5 && x.l[i] <= a * 1.01 && x.c[i] > a && x.c[i - 1] > a1;
            }),
            new Signal("box-breakout", "박스권 상단 돌파", (x, i) -> {
                if (i < 21) return false;
                double hh = maxOf(x.h, i - 20, i - 1), ll = minOf(x.l, i - 20, i - 1);
                return (hh - ll) / ll <= 0.2 && x.c[i] > hh;
            }),
            new Signal("high60-breakout", "60일 신고가 돌파", (x, i) -> i >= 61 && x.c[i] > maxOf(x.h, i - 60, i - 1)),
            new Signal("fib-retrace", "피보나치 되돌림 반등", Signals::fibRetrace),
            new Signal("volume-surge", "거래량 급증 양봉", (x, i) -> i >= 21 && x.v[i] >= 3 * avg(x.v, i - 20, i - 1) && x.c[i] > x.o[i] && x.c[i] > x.c[i - 1]),
            new Signal("long-bull", "장대양봉", (x, i) -> {
                if (i < 21) return false;
                double bd = x.c[i] - x.o[i];
                return bd / x.o[i] >= 0.1 && bd >= 3 * avgBody(x, i - 20, i - 1) && x.h[i] - x.c[i] <= (x.h[i] - x.l[i]) * 0.25;
            }),
            new Signal("bull-engulfing", "상승 장악형", (x, i) -> ok(x.sma20[i - 1]) && x.c[i - 1] < x.o[i - 1] && x.c[i - 1] < x.sma20[i - 1]
                    && x.c[i] > x.o[i] && x.o[i] <= x.c[i - 1] && x.c[i] >= x.o[i - 1]),
            new Signal("hammer", "망치형 (아래꼬리 반등)", (x, i) -> {
                if (i < 5 || !ok(x.sma20[i])) return false;
                double bd = Math.abs(x.c[i] - x.o[i]), range = x.h[i] - x.l[i];
                double lower = Math.min(x.o[i], x.c[i]) - x.l[i], upper = x.h[i] - Math.max(x.o[i], x.c[i]);
                return range > 0 && x.c[i] < x.sma20[i] && x.c[i] < x.c[i - 5] && lower >= range * 0.6 && lower >= bd * 2 && upper <= Math.max(bd, range * 0.1);
            }),
            new Signal("rsi-rebound", "RSI 과매도 탈출", (x, i) -> ok(x.rsi14[i - 1]) && ok(x.rsi14[i]) && x.rsi14[i - 1] < 30 && x.rsi14[i] >= 30),
            new Signal("macd-cross", "MACD 골든크로스 (0선 아래)", (x, i) -> ok(x.macdSig[i - 1]) && ok(x.macdSig[i])
                    && x.macd[i - 1] <= x.macdSig[i - 1] && x.macd[i] > x.macdSig[i] && x.macd[i] < 0),
            new Signal("bb-lower", "볼린저 하단 복귀", (x, i) -> ok(x.bbLo[i - 1]) && ok(x.bbLo[i]) && x.c[i - 1] < x.bbLo[i - 1] && x.c[i] > x.bbLo[i]),
            new Signal("bb-squeeze", "볼린저 수축 후 상단 돌파", (x, i) -> {
                if (i < 121 || !ok(x.bbWidth[i - 1]) || !ok(x.bbUp[i])) return false;
                int below = 0, cnt = 0;
                for (int j = i - 120; j <= i - 1; j++) if (ok(x.bbWidth[j])) { cnt++; if (x.bbWidth[j] <= x.bbWidth[i - 1]) below++; }
                return cnt >= 100 && below <= cnt * 0.1 && x.c[i] > x.bbUp[i];
            }),
            new Signal("ma5-20-cross", "단기 골든크로스 (5/20일)", (x, i) -> ok(x.sma5[i - 1]) && ok(x.sma20[i - 1]) && x.sma5[i - 1] <= x.sma20[i - 1] && x.sma5[i] > x.sma20[i]),
            new Signal("ma200-cross", "200일선 상향 돌파", (x, i) -> ok(x.sma200[i - 1]) && x.c[i - 1] < x.sma200[i - 1] && x.c[i] > x.sma200[i]),
            new Signal("disparity-rebound", "이격도 과매도 반등", (x, i) -> ok(x.sma20[i - 1]) && x.c[i - 1] <= x.sma20[i - 1] * 0.85 && bull(x, i) && x.c[i] > x.h[i - 1]),
            new Signal("double-bottom", "쌍바닥 (W) 넥라인 돌파", (x, i) -> { double n = doubleBottomNeck(x, i); return ok(n) && x.c[i] > n; }),
            new Signal("triangle-breakout", "삼각수렴 돌파", (x, i) -> { double t = triangleTop(x, i); return ok(t) && x.c[i] > t; }),
            new Signal("bull-flag", "상승 깃발", (x, i) -> { double f = flagHigh(x, i); return ok(f) && x.c[i] > f; }),
            new Signal("gap-up", "갭 상승 유지", (x, i) -> x.o[i] > x.h[i - 1] * 1.02 && x.l[i] > x.h[i - 1] && bull(x, i)),
            new Signal("support-bounce", "전저점 지지 반등", (x, i) -> {
                if (i < 61) return false;
                double L = minOf(x.l, i - 60, i - 11);
                return x.l[i] <= L * 1.03 && x.l[i] >= L * 0.97 && minOf(x.l, i - 10, i - 1) >= L * 0.97 && bull(x, i) && x.c[i] > L * 1.03;
            }),
            new Signal("high52-breakout", "52주 신고가", (x, i) -> i >= 366 && x.c[i] > maxOf(x.h, i - 365, i - 1)),
            new Signal("three-soldiers", "적삼병", (x, i) -> {
                if (i < 4 || !downtrend(x, i - 3)) return false;
                for (int j = i - 2; j <= i; j++) {
                    if (!bull(x, j) || body(x, j) / x.o[j] < 0.02 || x.h[j] - x.c[j] > body(x, j) * 0.5) return false;
                    if (j > i - 2 && !(x.c[j] > x.c[j - 1] && x.o[j] >= x.o[j - 1] && x.o[j] <= x.c[j - 1])) return false;
                }
                return true;
            }),
            new Signal("morning-star", "샛별형", (x, i) -> {
                if (i < 3) return false;
                int a = i - 2, b = i - 1;
                return bear(x, a) && body(x, a) / x.o[a] >= 0.04 && downtrend(x, a) && body(x, b) <= body(x, a) * 0.3
                        && Math.max(x.o[b], x.c[b]) <= x.c[a] * 1.01 && bull(x, i) && x.c[i] > (x.o[a] + x.c[a]) / 2;
            }),
            new Signal("bull-harami", "상승 잉태형", (x, i) -> i >= 2 && bear(x, i - 1) && body(x, i - 1) / x.o[i - 1] >= 0.04 && downtrend(x, i - 1)
                    && bull(x, i) && x.o[i] > x.c[i - 1] && x.c[i] < x.o[i - 1]),
            new Signal("stoch-cross", "스토캐스틱 과매도 교차", (x, i) -> ok(x.stD[i - 1]) && x.stK[i - 1] <= x.stD[i - 1] && x.stK[i] > x.stD[i] && x.stD[i] < 20),
            new Signal("rsi-divergence", "RSI 강세 다이버전스", (x, i) -> rsiDiv(x, i) && bull(x, i)),
            new Signal("macd-zero", "MACD 0선 상향 돌파", (x, i) -> ok(x.macd[i - 1]) && x.macd[i - 1] <= 0 && x.macd[i] > 0),
            new Signal("ichimoku-break", "일목균형표 구름대 돌파", (x, i) -> {
                double t0 = cloudTop(x, i - 1), t1 = cloudTop(x, i);
                return ok(t0) && ok(t1) && x.c[i - 1] <= t0 && x.c[i] > t1 && ok(x.tenkan[i]) && ok(x.kijun[i]) && x.tenkan[i] > x.kijun[i];
            }),
            new Signal("adx-trend", "ADX 추세 시작", (x, i) -> ok(x.adx[i - 1]) && x.adx[i - 1] < 25 && x.adx[i] >= 25 && x.pdi[i] > x.mdi[i]),
            new Signal("obv-lead", "OBV 선행 신고가", (x, i) -> i >= 61 && x.obv[i] > maxOf(x.obv, i - 60, i - 1)
                    && x.obv[i - 1] <= maxOf(x.obv, i - 61, i - 2) && x.c[i] < maxOf(x.h, i - 60, i - 1) * 0.95)
    );

    private static final java.util.Map<String, Signal> BY_KEY = new java.util.HashMap<>();
    static { for (Signal s : ALL) BY_KEY.put(s.key(), s); }

    /** Signal by key; unknown key = error. */
    public static Signal byKey(String key) {
        Signal s = BY_KEY.get(key);
        if (s == null) throw new IllegalArgumentException("unknown signal " + key);
        return s;
    }
}
