package arena.signal;

/**
 * Technical indicators, ported operation-for-operation from bt lib/indicators.mts so results are bit-identical
 * (same IEEE double operations in the same order). NaN = "not enough data yet" (bt: null).
 * Analytics only — money is never computed here.
 */
public final class Indicators {
    private Indicators() {}

    static final double NA = Double.NaN;

    public static boolean ok(double x) { return !Double.isNaN(x); }

    private static double[] na(int n) { double[] a = new double[n]; java.util.Arrays.fill(a, NA); return a; }

    /** Simple moving average (running sum, as bt). */
    public static double[] sma(double[] v, int n) {
        double[] out = na(v.length);
        double sum = 0;
        for (int i = 0; i < v.length; i++) {
            sum += v[i];
            if (i >= n) sum -= v[i - n];
            if (i >= n - 1) out[i] = sum / n;
        }
        return out;
    }

    /** EMA seeded with the SMA of the first n values. */
    public static double[] ema(double[] v, int n) {
        double[] out = na(v.length);
        double k = 2.0 / (n + 1), prev = NA, sum = 0;
        for (int i = 0; i < v.length; i++) {
            if (Double.isNaN(prev)) {
                sum += v[i];
                if (i == n - 1) prev = sum / n;
            } else {
                prev = v[i] * k + prev * (1 - k);
            }
            out[i] = prev;
        }
        return out;
    }

    /** Rolling population standard deviation. */
    public static double[] rollingStd(double[] v, int n) {
        double[] m = sma(v, n), out = na(v.length);
        for (int i = 0; i < v.length; i++) {
            if (!ok(m[i])) continue;
            double s = 0;
            for (int j = i - n + 1; j <= i; j++) { double d = v[j] - m[i]; s += d * d; }
            out[i] = Math.sqrt(s / n);
        }
        return out;
    }

    /** No movement at all reads as neutral 50, not overbought 100. */
    private static double rsiOf(double g, double l) { return l == 0 ? (g == 0 ? 50 : 100) : 100 - 100 / (1 + g / l); }

    /** RSI (Wilder), seeded by the average of the first n changes. */
    public static double[] rsi(double[] c, int n) {
        double[] out = na(c.length);
        double g = 0, l = 0;
        for (int i = 1; i < c.length; i++) {
            double d = c[i] - c[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0);
            if (i <= n) {
                g += up / n; l += dn / n;
                if (i == n) out[i] = rsiOf(g, l);
            } else {
                g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n;
                out[i] = rsiOf(g, l);
            }
        }
        return out;
    }

    static double hh(double[] a, int i, int n) { double m = Double.NEGATIVE_INFINITY; for (int j = i - n + 1; j <= i; j++) m = Math.max(m, a[j]); return m; }
    static double ll(double[] a, int i, int n) { double m = Double.POSITIVE_INFINITY; for (int j = i - n + 1; j <= i; j++) m = Math.min(m, a[j]); return m; }

    public record Stoch(double[] k, double[] d) {}

    /** Slow stochastic (n, 3, 3). */
    public static Stoch stochastic(double[] h, double[] l, double[] c, int n) {
        double[] raw = na(c.length);
        for (int i = n - 1; i < c.length; i++) {
            double hi = hh(h, i, n), lo = ll(l, i, n);
            raw[i] = hi > lo ? ((c[i] - lo) / (hi - lo)) * 100 : 50;
        }
        double[] k = avg3(raw);
        return new Stoch(k, avg3(k));
    }

    private static double[] avg3(double[] a) {
        double[] out = na(a.length);
        for (int i = 2; i < a.length; i++) if (ok(a[i]) && ok(a[i - 1]) && ok(a[i - 2])) out[i] = (a[i] + a[i - 1] + a[i - 2]) / 3;
        return out;
    }

    public record Ichimoku(double[] tenkan, double[] kijun, double[] spanA, double[] spanB) {}

    /** Leading spans are drawn 26 bars ahead, so the value visible at t was computed at t−26 (no future data). */
    public static Ichimoku ichimoku(double[] h, double[] l) {
        int n = h.length;
        double[] tenkan = na(n), kijun = na(n), spanA = na(n), spanB = na(n);
        for (int i = 0; i < n; i++) {
            if (i >= 8) tenkan[i] = (hh(h, i, 9) + ll(l, i, 9)) / 2;
            if (i >= 25) kijun[i] = (hh(h, i, 26) + ll(l, i, 26)) / 2;
        }
        for (int i = 26; i < n; i++) {
            if (ok(tenkan[i - 26]) && ok(kijun[i - 26])) spanA[i] = (tenkan[i - 26] + kijun[i - 26]) / 2;
            if (i - 26 >= 51) spanB[i] = (hh(h, i - 26, 52) + ll(l, i - 26, 52)) / 2;
        }
        return new Ichimoku(tenkan, kijun, spanA, spanB);
    }

    public record Adx(double[] adx, double[] pdi, double[] mdi) {}

    /** ADX / +DI / −DI (Wilder). */
    public static Adx adx(double[] h, double[] l, double[] c, int n) {
        int len = c.length;
        double[] adx = na(len), pdiA = na(len), mdiA = na(len);
        double tr = 0, pdm = 0, mdm = 0, adxv = 0;
        double[] dx = new double[len];
        int dxn = 0;
        for (int i = 1; i < len; i++) {
            double t = Math.max(Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1])), Math.abs(l[i] - c[i - 1]));
            double up = h[i] - h[i - 1], dn = l[i - 1] - l[i];
            double p = up > dn && up > 0 ? up : 0, m = dn > up && dn > 0 ? dn : 0;
            if (i <= n) { tr += t; pdm += p; mdm += m; }
            else { tr = tr - tr / n + t; pdm = pdm - pdm / n + p; mdm = mdm - mdm / n + m; }
            if (i < n) continue;
            double pdi = tr > 0 ? (100 * pdm) / tr : 0, mdi = tr > 0 ? (100 * mdm) / tr : 0;
            pdiA[i] = pdi; mdiA[i] = mdi;
            double d = pdi + mdi > 0 ? (100 * Math.abs(pdi - mdi)) / (pdi + mdi) : 0;
            dx[dxn++] = d;
            if (dxn == n) { double s = 0; for (int j = 0; j < n; j++) s += dx[j]; adxv = s / n; adx[i] = adxv; }
            else if (dxn > n) { adxv = (adxv * (n - 1) + d) / n; adx[i] = adxv; }
        }
        return new Adx(adx, pdiA, mdiA);
    }

    /** OBV on traded value: add the bar's value on up closes, subtract on down closes. */
    public static double[] obv(double[] c, double[] v) {
        double[] out = new double[c.length];
        for (int i = 1; i < c.length; i++) out[i] = out[i - 1] + (c[i] > c[i - 1] ? v[i] : c[i] < c[i - 1] ? -v[i] : 0);
        return out;
    }
}
