package arena.signal;

import java.util.List;

import static arena.signal.Indicators.ok;

/**
 * Per-market indicator arrays over a bar series (bt lib/signals.mts ctxOf + lib/universe1h.mts prepare1h).
 * Index i only depends on bars 0..i, so detecting at i never sees the future.
 * For hourly bars the "20/50/200-day" lines are 20/50/200-bar lines; liquidity = traded KRW of the last 24 bars.
 */
public final class SignalContext {
    public final String market;
    public final long[] time; // bar open, epoch seconds
    public final double[] o, h, l, c, v; // v = traded KRW
    public final double[] sma5, sma20, sma50, sma200, avgValue24h;
    public final double[] rsi14, macd, macdSig, bbUp, bbLo, bbWidth, stK, stD, tenkan, kijun, spanA, spanB, adx, pdi, mdi, obv;

    public record Bar(long time, double open, double high, double low, double close, double value) {}

    public SignalContext(String market, List<Bar> bars) {
        this.market = market;
        int n = bars.size();
        time = new long[n]; o = new double[n]; h = new double[n]; l = new double[n]; c = new double[n]; v = new double[n];
        for (int i = 0; i < n; i++) {
            Bar b = bars.get(i);
            time[i] = b.time(); o[i] = b.open(); h[i] = b.high(); l[i] = b.low(); c[i] = b.close(); v[i] = b.value();
        }
        sma5 = Indicators.sma(c, 5);
        sma20 = Indicators.sma(c, 20);
        sma50 = Indicators.sma(c, 50);
        sma200 = Indicators.sma(c, 200);
        double[] day = Indicators.sma(v, 24);
        avgValue24h = new double[n];
        for (int i = 0; i < n; i++) avgValue24h[i] = day[i] * 24; // NaN stays NaN

        double[] e12 = Indicators.ema(c, 12), e26 = Indicators.ema(c, 26);
        macd = new double[n];
        for (int i = 0; i < n; i++) macd[i] = ok(e12[i]) && ok(e26[i]) ? e12[i] - e26[i] : Double.NaN;
        macdSig = new double[n];
        java.util.Arrays.fill(macdSig, Double.NaN);
        int first = 0;
        while (first < n && !ok(macd[first])) first++;
        if (first < n) {
            double[] sig = Indicators.ema(java.util.Arrays.copyOfRange(macd, first, n), 9);
            System.arraycopy(sig, 0, macdSig, first, sig.length);
        }

        double[] sd = Indicators.rollingStd(c, 20);
        bbUp = new double[n]; bbLo = new double[n]; bbWidth = new double[n];
        for (int i = 0; i < n; i++) {
            boolean both = ok(sma20[i]) && ok(sd[i]);
            bbUp[i] = both ? sma20[i] + 2 * sd[i] : Double.NaN;
            bbLo[i] = both ? sma20[i] - 2 * sd[i] : Double.NaN;
            bbWidth[i] = both && sma20[i] != 0 ? (4 * sd[i]) / sma20[i] : Double.NaN;
        }
        rsi14 = Indicators.rsi(c, 14);
        Indicators.Stoch st = Indicators.stochastic(h, l, c, 14);
        stK = st.k(); stD = st.d();
        Indicators.Ichimoku ich = Indicators.ichimoku(h, l);
        tenkan = ich.tenkan(); kijun = ich.kijun(); spanA = ich.spanA(); spanB = ich.spanB();
        Indicators.Adx dmi = Indicators.adx(h, l, c, 14);
        adx = dmi.adx(); pdi = dmi.pdi(); mdi = dmi.mdi();
        obv = Indicators.obv(c, v);
    }

    public int size() { return c.length; }
}
