package arena.investor;

import org.junit.jupiter.api.Test;

import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;

/** The learning rules on hand-made inputs: evidence, suggestions, when an investor learns, keeps or reverts. */
class LearningTest {
    static final Instant T = Instant.parse("2026-12-20T00:05:00Z");
    static final List<Judgment> GEN0 = Population.gen0();

    /** Evidence where slots=10 earns +2%, everyone else 0 (gen0 has plenty of each slots choice). */
    static Map<String, Map<String, Learning.Group>> slotsTen() {
        Map<Integer, Judgment> js = new HashMap<>();
        Map<Integer, Double> ret = new HashMap<>();
        for (int a = 0; a < GEN0.size(); a++) { js.put(a, GEN0.get(a)); ret.put(a, GEN0.get(a).slots() == 10 ? 0.02 : 0.0); }
        return Learning.evidence(js, ret, Set.of());
    }

    static Judgment withSlots(int slots) { return GEN0.stream().filter(j -> j.slots() == slots).findFirst().orElseThrow(); }

    @Test void evidenceAveragesEachChoiceAndLeavesOutChangedInvestors() {
        Map<Integer, Judgment> js = Map.of(1, GEN0.get(0), 2, GEN0.get(1), 3, GEN0.get(2));
        Map<Integer, Double> ret = Map.of(1, 0.01, 2, 0.03, 3, -0.5);
        var ev = Learning.evidence(js, ret, Set.of(3));
        int n = ev.get("metric").values().stream().mapToInt(Learning.Group::n).sum();
        assertThat(n).isEqualTo(2);                                                   // investor 3 left out
        if (GEN0.get(0).metric().equals(GEN0.get(1).metric()))
            assertThat(ev.get("metric").get(GEN0.get(0).metric()).ret()).isEqualTo(0.02);
    }

    @Test void suggestsTheDifferenceThatLeadsLeagueWide() {
        var ev = slotsTen();
        Judgment me = withSlots(3);
        Judgment giver = Learning.with(me, "slots", "10");
        Learning.Suggestion s = Learning.suggest(me, giver, ev);
        assertThat(s.dim()).isEqualTo("slots");
        assertThat(s.from()).isEqualTo("3");
        assertThat(s.to()).isEqualTo("10");
        assertThat(s.gap()).isCloseTo(0.02, org.assertj.core.data.Offset.offset(1e-12));
        assertThat(s.with().ret()).isCloseTo(0.02, org.assertj.core.data.Offset.offset(1e-12));
        assertThat(s.without().ret()).isEqualTo(0.0);
        // the other way round the difference loses money: no suggestion
        assertThat(Learning.suggest(giver, me, ev)).isNull();
        // a lead below GAP is not a suggestion
        Map<Integer, Judgment> js = new HashMap<>();
        Map<Integer, Double> ret = new HashMap<>();
        for (int a = 0; a < GEN0.size(); a++) { js.put(a, GEN0.get(a)); ret.put(a, GEN0.get(a).slots() == 10 ? Learning.GAP / 2 : 0.0); }
        assertThat(Learning.suggest(me, giver, Learning.evidence(js, ret, Set.of()))).isNull();
    }

    @Test void smallGroupsAreNotEvidence() {
        Map<Integer, Judgment> js = new HashMap<>();
        Map<Integer, Double> ret = new HashMap<>();
        int tens = 0;
        for (int a = 0; a < GEN0.size(); a++) {
            if (GEN0.get(a).slots() == 10 && ++tens >= Learning.MIN_GROUP) continue;  // only MIN_GROUP - 1 investors with 10
            js.put(a, GEN0.get(a)); ret.put(a, GEN0.get(a).slots() == 10 ? 0.05 : 0.0);
        }
        Judgment me = withSlots(3);
        assertThat(Learning.suggest(me, Learning.with(me, "slots", "10"), Learning.evidence(js, ret, Set.of()))).isNull();
    }

    static List<Learning.Received> received(Judgment me, int days) {
        List<Learning.Received> out = new ArrayList<>();
        Learning.Suggestion s = new Learning.Suggestion("slots", String.valueOf(me.slots()), "10", 0.02, new Learning.Group(60, 0.02), new Learning.Group(70, 0));
        for (int d = 0; d < days; d++) out.add(new Learning.Received(T.minus(Duration.ofDays(d)), 7, s));
        return out;
    }

    @Test void learnsOnlyAfterTheWaitFromRepeatedSuggestionsThatStillHold() {
        var ev = slotsTen();
        Judgment me = withSlots(3);
        Instant born = T.minus(Learning.WAIT);
        Learning.Change c = Learning.learn(5, me, born, T, received(me, 3), ev, Set.of(me.key()), -0.01);
        assertThat(c.kind()).isEqualTo("learn");
        assertThat(c.after()).isEqualTo(Learning.with(me, "slots", "10"));
        assertThat(c.evidence()).containsEntry("days", 3).containsEntry("excessBefore", -0.01).containsEntry("givers", List.of(7));
        // too early, too few days, lead gone today, judgment taken, suggestion made before the last change
        assertThat(Learning.learn(5, me, born.plusSeconds(1), T, received(me, 3), ev, Set.of(), 0)).isNull();
        assertThat(Learning.learn(5, me, born, T, received(me, Learning.MIN_DAYS - 1), ev, Set.of(), 0)).isNull();
        Map<Integer, Judgment> js = new HashMap<>();
        for (int a = 0; a < GEN0.size(); a++) js.put(a, GEN0.get(a));
        assertThat(Learning.learn(5, me, born, T, received(me, 3), Learning.evidence(js, Map.of(), Set.of()), Set.of(), 0)).isNull();
        assertThat(Learning.learn(5, me, born, T, received(me, 3), ev, Set.of(c.after().key()), 0)).isNull();
        List<Learning.Received> old = received(me, 3).stream().map(r -> new Learning.Received(r.at().minus(Learning.WAIT), r.from(), r.s())).toList();
        assertThat(Learning.learn(5, me, born, T, old, ev, Set.of(), 0)).isNull();
        // a suggestion about a choice the investor no longer has does not count
        assertThat(Learning.learn(5, Learning.with(me, "slots", "5"), born, T, received(me, 3), ev, Set.of(), 0)).isNull();
    }

    @Test void aLearnIsKeptOrRevertedAfterTheWait() {
        Judgment before = withSlots(3), after = Learning.with(before, "slots", "10");
        Learning.Last last = new Learning.Last("learn", T.minus(Learning.WAIT), "slots", "3", "10", -0.01);
        Learning.Change keep = Learning.check(5, after, last, T, 0.0, Set.of());
        assertThat(keep.kind()).isEqualTo("keep");
        assertThat(keep.after()).isEqualTo(after);
        Learning.Change back = Learning.check(5, after, last, T, -0.02, Set.of());
        assertThat(back.kind()).isEqualTo("revert");
        assertThat(back.after()).isEqualTo(before);
        assertThat(back.evidence()).containsEntry("excessBefore", -0.01).containsEntry("excessAfter", -0.02);
        // reverting into a judgment someone else holds keeps it instead
        assertThat(Learning.check(5, after, last, T, -0.02, Set.of(before.key())).kind()).isEqualTo("keep");
        // not due yet, already checked, or not a learn
        assertThat(Learning.check(5, after, last, T.minusSeconds(1), -0.02, Set.of())).isNull();
        assertThat(Learning.check(5, after, new Learning.Last("keep", last.at(), "slots", "10", "10", null), T, -0.02, Set.of())).isNull();
        assertThat(Learning.check(5, after, null, T, -0.02, Set.of())).isNull();
    }

    @Test void labelsCoverEveryChoice() {
        for (var d : Judgment.SPACE.entrySet()) {
            assertThat(Labels.DIM).containsKey(d.getKey());
            for (Object v : d.getValue()) assertThat(Labels.value(d.getKey(), v)).as(d.getKey() + "=" + v).isNotEqualTo(String.valueOf(v));
        }
        assertThat(Labels.tech("box-breakout|tp0.05sl0.03|any")).isEqualTo("박스권 상단 돌파 · +5% / −3% · BTC 무관");
    }
}
