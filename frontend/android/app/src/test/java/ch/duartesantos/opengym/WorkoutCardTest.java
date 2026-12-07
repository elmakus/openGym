package ch.duartesantos.opengym;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

/** The workout notification's buttons with the page asleep: the same moves as the iPhone's Live Activity. */
public class WorkoutCardTest {
    private static final long NOW = 1_762_400_000_000L;

    private static String set(int e, int s, int unit, int rest) {
        return "{\"exId\":\"x" + e + "\",\"entryIdx\":" + e + ",\"setIdx\":" + s + ",\"unit\":" + unit
                + ",\"exName\":\"Bench " + e + "\",\"setLine\":\"Set " + (s + 1) + " of 3\",\"target\":\"80 kg × 8\",\"restAfter\":" + rest + "}";
    }

    // Bench (entry 0) sets 1 and 2 to go, then rows (entry 1), as lib/live-activity.js sends it.
    private static JSONObject state() throws Exception {
        return new JSONObject("{\"name\":\"Push\",\"cur\":" + set(0, 1, 0, 90)
                + ",\"ahead\":[" + set(0, 2, 0, 90) + "," + set(1, 0, 1, 60) + "]"
                + ",\"unitStarts\":[" + set(1, 0, 1, 60) + "]"
                + ",\"restEndsAt\":null,\"restLeft\":null,\"restTotal\":null,\"done\":1,\"total\":4}");
    }

    @Test
    public void aTapThePageHasNotDrainedYetKeepsItsOlderStateOut() throws Exception {
        JSONArray events = new JSONArray("[{\"id\":\"a\",\"wid\":\"w1\",\"type\":\"setDone\"},{\"id\":\"b\",\"wid\":\"w0\",\"type\":\"setDone\"}]");
        // Nothing drained yet: the tap for this workout is news to the page.
        assertTrue(WorkoutCard.hasUnseen(events, "w1", java.util.Collections.<String>emptySet()));
        // Drained: the page built its state with it.
        assertFalse(WorkoutCard.hasUnseen(events, "w1", java.util.Collections.singleton("a")));
        // Another workout's leftover tap never holds this one's card back.
        assertFalse(WorkoutCard.hasUnseen(events, "w2", java.util.Collections.<String>emptySet()));
        assertFalse(WorkoutCard.hasUnseen(new JSONArray(), "w1", java.util.Collections.<String>emptySet()));
        assertFalse(WorkoutCard.hasUnseen(null, "w1", java.util.Collections.<String>emptySet()));
    }

    @Test
    public void logSetMovesOnAndStartsTheRestAfterIt() throws Exception {
        WorkoutCard.Move m = WorkoutCard.logSet(state(), "w1", "0:1", NOW);
        assertNotNull(m);
        assertEquals("setDone", m.event.getString("type"));
        assertEquals("x0", m.event.getString("exId"));
        assertEquals(1, m.event.getInt("setIdx"));
        assertEquals(NOW, m.event.getLong("at"));
        assertEquals("0:2", WorkoutCard.key(WorkoutCard.cur(m.state)));
        assertEquals(1, m.state.getJSONArray("ahead").length());
        assertEquals(2, m.state.getInt("done"));
        assertEquals(90_000, m.restMs);
        assertEquals(NOW + 90_000, m.state.getLong("restEndsAt"));
        assertTrue(WorkoutCard.resting(m.state, NOW + 1000));
        assertFalse(WorkoutCard.resting(m.state, NOW + 91_000));
    }

    @Test
    public void logSetCarriesTheStableIdAndTheAdpSnapshotItShowed() throws Exception {
        JSONObject st = laid();
        JSONObject cur = st.getJSONObject("cur");
        cur.put("sid", "s1");
        cur.put("adp", new JSONObject("{\"w\":80,\"r\":8,\"u\":\"kg\"}"));
        WorkoutCard.Move m = WorkoutCard.logSet(st, "w1", "0:1", NOW);
        assertNotNull(m);
        assertEquals("s1", m.event.getString("sid"));
        assertEquals(80, m.event.getJSONObject("adp").getDouble("w"), 0.0001);
        assertEquals(8, m.event.getJSONObject("adp").getInt("r"));
        assertEquals("kg", m.event.getJSONObject("adp").getString("u"));
    }

    @Test
    public void aWeightStepToZeroIsExplicitAndTravelsWithLogSet() throws Exception {
        JSONObject st = laid();
        JSONObject cur = st.getJSONObject("cur");
        cur.put("sid", "s1");
        cur.put("adp", new JSONObject("{\"w\":80,\"r\":8,\"u\":\"kg\"}"));
        cur.put("adj", new JSONObject("{\"w\":{\"v\":[0,80],\"t\":[\"0 kg\",\"80 kg\"],\"i\":1}}"));
        WorkoutCard.Move down = WorkoutCard.adjust(st, "w1", "0:1", "w", -1, NOW);
        assertNotNull(down);
        assertEquals(0, down.event.getDouble("value"), 0.0001);
        assertEquals("s1", down.event.getString("sid"));
        assertEquals(true, down.state.getJSONObject("cur").getJSONObject("adp").getBoolean("z"));
        WorkoutCard.Move log = WorkoutCard.logSet(down.state, "w1", "0:1", NOW + 1);
        assertNotNull(log);
        assertTrue(log.event.getJSONObject("adp").getBoolean("z"));
        // Stepping back up is no zero intent any more.
        WorkoutCard.Move up = WorkoutCard.adjust(down.state, "w1", "0:1", "w", 1, NOW + 2);
        assertFalse(up.state.getJSONObject("cur").getJSONObject("adp").has("z"));
    }

    @Test
    public void aPerSideWeightStepOnlyChangesTheSnapshotLimbItShowed() throws Exception {
        JSONObject st = laid();
        JSONObject cur = st.getJSONObject("cur");
        cur.put("sid", "p1");
        cur.put("adp", new JSONObject("{\"u\":\"kg\",\"side\":\"R\","
                + "\"L\":{\"w\":20,\"r\":4},\"R\":{\"w\":20,\"r\":4}}"));
        cur.put("adj", new JSONObject("{\"w\":{\"v\":[0,20],\"t\":[\"0 kg\",\"20 kg\"],\"i\":1}}"));
        WorkoutCard.Move m = WorkoutCard.adjust(st, "w1", "0:1", "w", -1, NOW);
        assertNotNull(m);
        JSONObject adp = m.state.getJSONObject("cur").getJSONObject("adp");
        assertEquals(20, adp.getJSONObject("L").getDouble("w"), 0.0001);
        assertEquals(0, adp.getJSONObject("R").getDouble("w"), 0.0001);
        assertTrue(adp.getJSONObject("R").getBoolean("z"));
        assertFalse(adp.getJSONObject("L").has("z"));
    }

    @Test
    public void blankRepsKeepBothSteppersRevealTheSeedAndQueueZeroWithoutAHiddenCount() throws Exception {
        JSONObject state = laid();
        JSONObject cur = WorkoutCard.cur(state);
        cur.put("blankR", new JSONArray("[\"set\"]"));
        cur.getJSONObject("tv").put("reps", "");
        cur.put("b", new JSONArray("[\"log\",\"wDown\",\"wUp\",\"rDown\",\"rUp\"]"));
        cur.getJSONObject("adj").put("r", new JSONObject("{\"v\":[8],\"t\":[\"\"],\"i\":0,\"step\":1,\"locale\":\"en-GB\"}"));
        assertEquals(java.util.Arrays.asList("log", "rDown", "rUp"), WorkoutCard.buttons(state, NOW, 3));
        assertEquals("set", WorkoutCard.logSet(state, "w1", "0:1", NOW).event.getJSONArray("blankR").getString(0));
        // The first step reveals the suggested count unchanged; the next one steps it.
        WorkoutCard.Move reveal = WorkoutCard.adjust(state, "w1", "0:1", "r", -1, NOW);
        assertEquals(8.0, reveal.event.getDouble("value"), 0.0);
        assertEquals("set", reveal.event.getJSONArray("revealR").getString(0));
        assertEquals("8", WorkoutCard.text(reveal.state, "reps"));
        assertEquals(0, WorkoutCard.cur(reveal.state).getJSONArray("blankR").length());
        WorkoutCard.Move plus = WorkoutCard.adjust(state, "w1", "0:1", "r", 1, NOW);
        assertEquals(8.0, plus.event.getDouble("value"), 0.0);
        WorkoutCard.Move up = WorkoutCard.adjust(reveal.state, "w1", "0:1", "r", 1, NOW);
        assertEquals(9.0, up.event.getDouble("value"), 0.0);
        assertEquals("9", WorkoutCard.text(up.state, "reps"));
        WorkoutCard.Move zero = up;
        for (int r = 8; r >= 0; r--) {
            zero = WorkoutCard.adjust(zero.state, "w1", "0:1", "r", -1, NOW);
            assertNotNull(zero);
            assertEquals((double) r, zero.event.getDouble("value"), 0.0);
        }
        assertEquals("0", WorkoutCard.text(zero.state, "reps"));
        assertEquals(0, WorkoutCard.logSet(zero.state, "w1", "0:1", NOW).event.getJSONArray("blankR").length());
    }

    @Test
    public void aPairRevealQueuesBothSidesWithoutARepEdit() throws Exception {
        JSONObject s = laid();
        JSONObject c = WorkoutCard.cur(s);
        c.put("adjustSide", "L").put("blankR", new JSONArray().put("L").put("R"));
        c.getJSONObject("adj").put("r", new JSONObject().put("v", new JSONArray().put(12)).put("t", new JSONArray().put("")).put("i", 0).put("step", 2).put("sides", "LR"));
        WorkoutCard.Move reveal = WorkoutCard.adjust(s, "w1", "0:1", "r", -1, NOW);
        assertEquals(12, reveal.event.getDouble("value"), 0);
        assertEquals("LR", reveal.event.getString("rSides"));
        assertEquals(2, reveal.event.getJSONArray("revealR").length());
        assertEquals(0, WorkoutCard.logSet(reveal.state, "w1", "0:1", NOW).event.getJSONArray("blankR").length());
        WorkoutCard.Move edit = WorkoutCard.adjust(reveal.state, "w1", "0:1", "r", 1, NOW);
        assertEquals(14, edit.event.getDouble("value"), 0);
        assertFalse(edit.event.has("revealR"));
    }

    @Test
    public void loggingAnAdpPairAfterRevealKeepsItsAsymmetricFacts() throws Exception {
        JSONObject s = laid();
        JSONObject c = WorkoutCard.cur(s);
        c.put("sid", "pair").put("adjustSide", "L").put("blankR", new JSONArray("[\"L\",\"R\"]"));
        c.put("adp", new JSONObject("{\"u\":\"kg\",\"side\":\"L\",\"L\":{\"w\":60,\"r\":5},\"R\":{\"w\":55,\"r\":8}}"));
        c.getJSONObject("adj").put("r", new JSONObject("{\"v\":[13],\"t\":[\"\"],\"i\":0,\"step\":2,\"sides\":\"LR\"}"));
        WorkoutCard.Move reveal = WorkoutCard.adjust(s, "w1", "0:1", "pair", "r", 1, NOW);
        JSONObject facts = WorkoutCard.logSet(reveal.state, "w1", "0:1", "pair", NOW + 1).event.getJSONObject("adp");
        assertEquals(5, facts.getJSONObject("L").getInt("r"));
        assertEquals(8, facts.getJSONObject("R").getInt("r"));

        WorkoutCard.Move edit = WorkoutCard.adjust(reveal.state, "w1", "0:1", "pair", "r", 1, NOW + 1);
        facts = WorkoutCard.logSet(edit.state, "w1", "0:1", "pair", NOW + 2).event.getJSONObject("adp");
        assertEquals(8, facts.getJSONObject("L").getInt("r"));
        assertEquals(7, facts.getJSONObject("R").getInt("r"));
    }

    @Test
    public void loggingAnAdpRepEditUsesTheSelectedSideRatherThanTheWeightSide() throws Exception {
        JSONObject s = laid();
        JSONObject c = WorkoutCard.cur(s);
        c.put("sid", "pair").put("adjustSide", "L").put("blankR", new JSONArray("[\"R\"]"));
        c.put("adp", new JSONObject("{\"u\":\"kg\",\"side\":\"L\",\"L\":{\"w\":60,\"r\":5},\"R\":{\"w\":55,\"r\":8}}"));
        c.getJSONObject("adj").put("r", new JSONObject("{\"v\":[8],\"t\":[\"\"],\"i\":0,\"step\":1,\"sides\":\"R\"}"));
        WorkoutCard.Move reveal = WorkoutCard.adjust(s, "w1", "0:1", "pair", "r", -1, NOW);
        WorkoutCard.Move edit = WorkoutCard.adjust(reveal.state, "w1", "0:1", "pair", "r", 1, NOW + 1);
        JSONObject facts = WorkoutCard.logSet(edit.state, "w1", "0:1", "pair", NOW + 2).event.getJSONObject("adp");
        assertEquals(5, facts.getJSONObject("L").getInt("r"));
        assertEquals(9, facts.getJSONObject("R").getInt("r"));
    }

    @Test
    public void aButtonFromACardThatMovedOnDoesNothing() throws Exception {
        assertNull(WorkoutCard.logSet(state(), "w1", "0:0", NOW));
        assertNull(WorkoutCard.nextExercise(state(), "w1", "1:0", NOW));
    }

    @Test
    public void structuralTapsQueueTheDrawnRowsIdEvenAfterItMoves() throws Exception {
        JSONObject st = state();
        st.getJSONObject("cur").put("sid", "bench").put("entryIdx", 3);
        for (String kind : new String[]{"addSet", "warm"}) {
            JSONObject event = WorkoutCard.queueOnly(st, "w1", kind, "0:1", "bench", NOW).event;
            assertEquals("bench", event.getString("sid"));
            assertEquals("x0", event.getString("exId"));
            // An older button at the same position must not borrow the new row's id.
            assertNull(WorkoutCard.queueOnly(st, "w1", kind, "3:1", "", NOW));
        }
    }

    @Test
    public void aButtonDrawnForAReplacedRowAtTheSamePositionDoesNothing() throws Exception {
        JSONObject st = state();
        st.getJSONObject("cur").put("sid", "new-row");
        // The button still carries the stable id of the row ADP replaced here.
        assertNull(WorkoutCard.logSet(st, "w1", "0:1", "old-row", NOW));
        assertNull(WorkoutCard.nextExercise(st, "w1", "0:1", "old-row", NOW));
        assertNull(WorkoutCard.adjust(st, "w1", "0:1", "old-row", "w", 1, NOW));
        assertNull(WorkoutCard.queueOnly(st, "w1", "warm", "0:1", "old-row", NOW));
        // Its own row still works, and a legacy button without an id keeps the position check.
        assertNotNull(WorkoutCard.logSet(st, "w1", "0:1", "new-row", NOW));
        assertNotNull(WorkoutCard.logSet(st, "w1", "0:1", (String) null, NOW));
        // The same id is still found after its row moved away from the old position.
        JSONObject moved = state();
        moved.getJSONObject("cur").put("sid", "new-row").put("entryIdx", 3);
        assertNotNull(WorkoutCard.logSet(moved, "w1", "0:1", "new-row", NOW));
        // An id from an older row is not accepted by a row that has none.
        st.getJSONObject("cur").remove("sid");
        assertNull(WorkoutCard.logSet(st, "w1", "0:1", "old-row", NOW));
    }

    @Test
    public void theLastSetHasNoRestAndLeavesAllDone() throws Exception {
        JSONObject s = new JSONObject("{\"name\":\"Push\",\"cur\":" + set(0, 2, 0, 90) + ",\"ahead\":[],\"unitStarts\":[],\"done\":3,\"total\":4}");
        WorkoutCard.Move m = WorkoutCard.logSet(s, "w1", "0:2", NOW);
        assertNotNull(m);
        assertNull(WorkoutCard.cur(m.state));
        assertEquals(0, m.restMs);
        assertEquals(4, m.state.getInt("done"));
        assertFalse(WorkoutCard.resting(m.state, NOW));
    }

    @Test
    public void nextExerciseSkipsToTheNextUnitWithoutTicking() throws Exception {
        WorkoutCard.Move m = WorkoutCard.nextExercise(state(), "w1", "0:1", NOW);
        assertNotNull(m);
        assertEquals("next", m.event.getString("type"));
        assertEquals(0, m.event.getInt("fromEntryIdx"));
        assertEquals("1:0", WorkoutCard.key(WorkoutCard.cur(m.state)));
        assertEquals(0, m.state.getJSONArray("ahead").length());
        assertEquals(0, m.state.getJSONArray("unitStarts").length());
        assertEquals(1, m.state.getInt("done"));
        // Nothing after the rows: no Next there.
        assertNull(WorkoutCard.nextUnitStart(m.state));
    }

    @Test
    public void skipRestOnlyWhileOneRuns() throws Exception {
        assertNull(WorkoutCard.skipRest(state(), "w1", NOW));
        WorkoutCard.Move logged = WorkoutCard.logSet(state(), "w1", "0:1", NOW);
        WorkoutCard.Move m = WorkoutCard.skipRest(logged.state, "w1", NOW + 5000);
        assertNotNull(m);
        assertEquals("restSkip", m.event.getString("type"));
        assertFalse(WorkoutCard.resting(m.state, NOW + 5000));
        assertFalse(m.state.has("restEndsAt"));
    }

    @Test
    public void readsTheLinesAndLabels() throws Exception {
        assertEquals("Set 2 of 3 · 80 kg × 8", WorkoutCard.setText(WorkoutCard.cur(state())));
        JSONObject attrs = new JSONObject("{\"labels\":{\"done\":\"Serie registrieren\",\"rest\":\"\"}}");
        assertEquals("Serie registrieren", WorkoutCard.label(attrs, "done", "Log set"));
        assertEquals("Rest", WorkoutCard.label(attrs, "rest", "Rest"));
        assertNull(WorkoutCard.parse("not json"));
    }

    @Test
    public void theChipSaysHowFarAlongTheSessionIs() {
        assertEquals("3/12", WorkoutCard.chipText(3, 12));
        assertEquals("12/12", WorkoutCard.chipText(14, 12));
        assertEquals("0/5", WorkoutCard.chipText(-1, 5));
        assertEquals("", WorkoutCard.chipText(0, 0));
    }

    /* ---------- the glance (v1.4.5) ---------- */

    private static JSONObject laid() throws Exception {
        JSONObject st = state();
        JSONObject cur = st.getJSONObject("cur");
        cur.put("tv", new JSONObject("{\"weight\":\"80 kg\",\"reps\":\"8\"}"));
        cur.put("adj", new JSONObject("{\"w\":{\"v\":[77.5,80,82.5],\"t\":[\"77.5 kg\",\"80 kg\",\"82.5 kg\"],\"i\":1},"
                + "\"e\":{\"v\":[-1,0,1,2],\"t\":[\"RIR \u2013\",\"RIR 0\",\"RIR 1\",\"RIR 2\"],\"i\":3}}"));
        cur.put("ck", new JSONArray("[\"effort\"]"));
        cur.getJSONObject("tv").put("effort", "RIR 2");
        cur.put("b", new JSONArray("[\"log\",\"wDown\",\"wUp\",\"next\",\"pause\"]"));
        st.put("g", new JSONObject("{\"lk\":\"clean\",\"sx\":[\"hr\",\"kcal\"],\"nx\":true,\"rb\":[\"log\",\"restAdd\",\"restSkip\"]}"));
        st.put("tv", new JSONObject("{\"hr\":\"132 bpm\"}"));
        st.put("tl", new JSONObject("{\"a.wUp\":\"More weight\",\"nextEx\":\"Next exercise\"}"));
        return st;
    }

    @Test
    public void blankRepStepperCanReachTwentyWithThePageAsleep() throws Exception {
        JSONObject s = laid();
        JSONObject c = WorkoutCard.cur(s);
        c.put("blankR", new JSONArray().put("set"));
        c.getJSONObject("tv").put("reps", "");
        c.put("b", new JSONArray("[\"log\",\"wDown\",\"wUp\",\"rDown\",\"rUp\"]"));
        c.getJSONObject("adj").put("r", new JSONObject("{\"v\":[4,5,6,7,8,9,10,11,12],\"t\":[\"4\",\"5\",\"6\",\"7\",\"\",\"9\",\"10\",\"11\",\"12\"],\"i\":4,\"step\":1,\"locale\":\"en-GB\"}"));
        assertEquals(8, WorkoutCard.adjust(s, "w1", "0:1", "r", -1, NOW).event.getDouble("value"), 0.0001);
        for (int r = 8; r <= 20; r++) {
            WorkoutCard.Move m = WorkoutCard.adjust(s, "w1", "0:1", "r", 1, NOW);
            assertNotNull(m);
            assertEquals(r, m.event.getDouble("value"), 0.0001);
            assertEquals(Integer.toString(r), WorkoutCard.text(m.state, "reps"));
            assertEquals(java.util.Arrays.asList("log", "rDown", "rUp"), WorkoutCard.buttons(m.state, NOW, 3));
            assertEquals(1, WorkoutCard.cur(m.state).getJSONObject("adj").getJSONObject("r").getJSONArray("v").length());
            assertEquals(0, WorkoutCard.logSet(m.state, "w1", "0:1", NOW).event.getJSONArray("blankR").length());
            s = m.state;
        }
        for (int r = 19; r >= 0; r--) {
            WorkoutCard.Move m = WorkoutCard.adjust(s, "w1", "0:1", "r", -1, NOW);
            assertNotNull(m);
            assertEquals(r, m.event.getDouble("value"), 0.0001);
            s = m.state;
        }
        assertEquals(0, WorkoutCard.adjust(s, "w1", "0:1", "r", -1, NOW).event.getDouble("value"), 0.0001);
    }

    @Test
    public void forecastRevealUsesTheCurrentSnapshotUntilWeightChanges() throws Exception {
        JSONObject s = laid();
        JSONObject c = WorkoutCard.cur(s);
        c.put("sid", "lift").put("blankR", new JSONArray().put("set"));
        c.put("adp", new JSONObject().put("w", 80).put("r", 8).put("u", "kg"));
        c.getJSONObject("adj").put("r", new JSONObject().put("v", new JSONArray().put(8)).put("t", new JSONArray().put("")).put("i", 0).put("step", 1)
                .put("forecast", new JSONObject().put("r", 14).put("w", 80).put("unit", "kg")));
        for (int dir : new int[]{-1, 1}) {
            WorkoutCard.Move reveal = WorkoutCard.adjust(s, "w1", "0:1", "lift", "r", dir, NOW);
            assertEquals(14, reveal.event.getDouble("value"), 0);
            assertEquals(80, reveal.event.getJSONObject("forecast").getDouble("w"), 0);
            assertEquals("14", WorkoutCard.text(reveal.state, "reps"));
            assertFalse(WorkoutCard.cur(reveal.state).getJSONObject("adj").getJSONObject("r").has("forecast"));
            assertEquals(0, WorkoutCard.logSet(reveal.state, "w1", "0:1", "lift", NOW).event.getJSONArray("blankR").length());
            assertEquals(14, WorkoutCard.logSet(reveal.state, "w1", "0:1", "lift", NOW).event.getJSONObject("adp").getInt("r"));
            assertEquals(15, WorkoutCard.adjust(reveal.state, "w1", "0:1", "lift", "r", 1, NOW).event.getDouble("value"), 0);
        }
        WorkoutCard.Move weight = WorkoutCard.adjust(s, "w1", "0:1", "lift", "w", 1, NOW);
        WorkoutCard.Move fallback = WorkoutCard.adjust(weight.state, "w1", "0:1", "lift", "r", 1, NOW);
        assertEquals(8, fallback.event.getDouble("value"), 0);
        assertFalse(fallback.event.has("forecast"));
    }

    @Test
    public void theBigLineIsWeightTimesRepsForAPlainLiftAndFollowsPlus() throws Exception {
        JSONObject st = laid();
        assertEquals("80 kg \u00d7 8", WorkoutCard.big(WorkoutCard.cur(st)));
        assertEquals("80\u00d78", WorkoutCard.shortText(WorkoutCard.cur(st)));
        WorkoutCard.Move m = WorkoutCard.adjust(st, "w1", "0:1", "w", 1, NOW);
        assertEquals("82.5 kg \u00d7 8", WorkoutCard.big(WorkoutCard.cur(m.state)));
        // A hold brings its own line; a set from before the glance keeps its target.
        JSONObject hold = new JSONObject(set(0, 0, 0, 60)).put("kd", "hold").put("bg", "45 s").put("sh", "45 s");
        assertEquals("45 s", WorkoutCard.big(hold));
        assertEquals("45 s", WorkoutCard.shortText(hold));
        assertEquals("80 kg \u00d7 8", WorkoutCard.big(new JSONObject(set(0, 0, 0, 60))));
        assertEquals("", WorkoutCard.shortText(new JSONObject(set(0, 0, 0, 60))));
    }

    @Test
    public void theMomentFollowsTheCard() throws Exception {
        JSONObject st = laid();
        assertEquals("work", WorkoutCard.phase(st, NOW));
        st.put("restEndsAt", NOW + 60_000);
        assertEquals("rest", WorkoutCard.phase(st, NOW));
        st.getJSONObject("cur").put("fr", true);
        assertEquals("between", WorkoutCard.phase(st, NOW));
        st.put("holdEndsAt", NOW + 30_000);
        assertEquals("hold", WorkoutCard.phase(st, NOW));
        st.remove("cur");
        assertEquals("done", WorkoutCard.phase(st, NOW));
        assertNull(WorkoutCard.glance(state()));
    }

    @Test
    public void onlyButtonsThatMeanSomethingNowAndThreeAtMost() throws Exception {
        JSONObject st = laid();
        // No rep list (no reps buttons asked for), Log set first, the − + pair kept together.
        assertEquals(java.util.Arrays.asList("log", "wDown", "wUp"), WorkoutCard.buttons(st, NOW, 3));
        assertEquals(java.util.Arrays.asList("log", "wDown", "wUp", "next", "pause"), WorkoutCard.buttons(st, NOW, 8));
        st.remove("unitStarts");
        assertFalse(WorkoutCard.buttons(st, NOW, 8).contains("next"));
        st.put("restEndsAt", NOW + 60_000);
        assertEquals(java.util.Arrays.asList("log", "restAdd", "restSkip"), WorkoutCard.buttons(st, NOW, 3));
        st.remove("cur");
        assertEquals(java.util.Arrays.asList("finish"), WorkoutCard.buttons(st, NOW, 3));
    }

    @Test
    public void theWordsSayTheSetOrWhatIsNext() throws Exception {
        JSONObject attrs = new JSONObject("{\"labels\":{\"rest\":\"Rest\",\"next\":\"Up next\",\"nextExercise\":\"Next exercise\",\"allDone\":\"All sets done\"}}");
        JSONObject st = laid();
        String[] w = WorkoutCard.words(attrs, st, NOW);
        assertEquals("Bench 0", w[0]);
        // Clean look: two details at most, the set's first, then the session's.
        assertEquals("Set 2 of 3 \u00b7 80 kg \u00d7 8 \u00b7 RIR 2 \u00b7 132 bpm", w[1]);
        st.put("restEndsAt", NOW + 60_000);
        w = WorkoutCard.words(attrs, st, NOW);
        assertEquals("Rest \u00b7 Bench 0", w[0]);
        assertEquals("Up next: Set 2 of 3 \u00b7 80 kg \u00d7 8", w[1]);
        st.getJSONObject("cur").put("fr", true);
        assertTrue(WorkoutCard.words(attrs, st, NOW)[1].startsWith("Next exercise: "));
        st.getJSONObject("g").put("nx", false);
        assertEquals("Push", WorkoutCard.words(attrs, st, NOW)[1]);
        st.remove("cur");
        st.put("done", 4);
        assertEquals("All sets done", WorkoutCard.words(attrs, st, NOW)[0]);
    }

    @Test
    public void plusStepsTheWeightShowsItAndQueuesTheValue() throws Exception {
        WorkoutCard.Move m = WorkoutCard.adjust(laid(), "w1", "0:1", "w", 1, NOW);
        assertNotNull(m);
        assertEquals("adjust", m.event.getString("type"));
        assertEquals(82.5, m.event.getDouble("value"), 0.0001);
        assertEquals("82.5 kg", WorkoutCard.text(m.state, "weight"));
        // The top of the list: nothing more to step to.
        assertNull(WorkoutCard.adjust(m.state, "w1", "0:1", "w", 1, NOW));
        // From a card that moved on, or for a list the set does not have.
        assertNull(WorkoutCard.adjust(laid(), "w1", "0:2", "w", 1, NOW));
        assertNull(WorkoutCard.adjust(laid(), "w1", "0:1", "r", 1, NOW));
    }

    @Test
    public void effortGoesRoundThroughNotRated() throws Exception {
        WorkoutCard.Move m = WorkoutCard.adjust(laid(), "w1", "0:1", "e", 1, NOW);
        assertNotNull(m);
        assertEquals(-1, m.event.getDouble("value"), 0.0001);
        assertEquals("RIR \u2013", WorkoutCard.text(m.state, "effort"));
    }

    @Test
    public void plusFifteenMovesTheRestOnlyWhileOneRuns() throws Exception {
        assertNull(WorkoutCard.addRest(laid(), "w1", 15, NOW));
        WorkoutCard.Move log = WorkoutCard.logSet(laid(), "w1", "0:1", NOW);
        WorkoutCard.Move m = WorkoutCard.addRest(log.state, "w1", 15, NOW + 10_000);
        assertNotNull(m);
        assertEquals(NOW + 105_000, m.state.getLong("restEndsAt"));
        assertEquals(95_000, m.restMs);
        assertEquals(15, m.event.getInt("sec"));
    }

    @Test
    public void pauseIsQueuedAsTheStateAskedForAndShowsAtOnce() throws Exception {
        WorkoutCard.Move m = WorkoutCard.queueOnly(laid(), "w1", "pause", NOW);
        assertTrue(m.event.getBoolean("on"));
        assertTrue(m.state.getBoolean("paused"));
        WorkoutCard.Move back = WorkoutCard.queueOnly(m.state, "w1", "pause", NOW);
        assertFalse(back.event.getBoolean("on"));
        assertEquals(0, WorkoutCard.queueOnly(laid(), "w1", "prev", NOW).event.getInt("fromEntryIdx"));
        assertNull(WorkoutCard.queueOnly(laid(), "w1", "launchRocket", NOW));
    }

    @Test
    public void onlyAPlainPictureInThePackageIsAStill() throws Exception {
        JSONObject st = laid();
        st.getJSONObject("cur").put("img", "exercise-media/still/0025.webp");
        assertEquals("exercise-media/still/0025.webp", WorkoutCard.stillPath(st));
        st.getJSONObject("cur").put("img", "../../secret.png");
        assertNull(WorkoutCard.stillPath(st));
        st.getJSONObject("cur").put("img", "exercise-media/gif/0025.mp4");
        assertNull(WorkoutCard.stillPath(st));
    }
    @Test
    public void ratingStepRetainsItsScaleAndSideWhenLoggedLater() throws Exception {
        JSONObject st = laid();
        JSONObject cur = st.getJSONObject("cur");
        cur.put("sid", "p1");
        cur.put("adp", new JSONObject().put("u", "kg").put("side", "R")
                .put("L", new JSONObject().put("w", 20).put("r", 4).put("d", true))
                .put("R", new JSONObject().put("w", 15).put("r", 4)));
        cur.put("adj", new JSONObject().put("e", new JSONObject().put("f", "rpe")
                .put("v", new JSONArray().put(-1).put(8)).put("t", new JSONArray().put("–").put("8")).put("i", 0)));
        WorkoutCard.Move m = WorkoutCard.adjust(st, "w1", "0:1", "p1", "e", 1, NOW);
        assertNotNull(m);
        assertEquals("kg", m.event.getString("unit"));
        assertEquals("rpe", m.event.getString("scale"));
        assertEquals("R", m.event.getString("side"));
        WorkoutCard.Move log = WorkoutCard.logSet(m.state, "w1", "0:1", "p1", NOW + 1);
        JSONObject adp = log.event.getJSONObject("adp");
        assertEquals(8, adp.getJSONObject("R").getDouble("v"), 1e-9);
        assertEquals("rpe", adp.getJSONObject("R").getString("f"));
        assertEquals(4, adp.getJSONObject("R").getInt("r"));
        assertFalse(adp.getJSONObject("L").has("v"));
    }
    @Test
    public void aSameRowChangeInvalidatesOldRenderedAdpActions() throws Exception {
        JSONObject st = laid();
        JSONObject cur = st.getJSONObject("cur");
        cur.put("sid", "stable");
        cur.put("adpRev", "page-one");
        cur.put("adp", new JSONObject().put("w", 80).put("r", 8));
        assertTrue(WorkoutCard.sameRevision(cur, "page-one"));
        assertFalse(WorkoutCard.sameRevision(cur, null));
        WorkoutCard.Move step = WorkoutCard.adjust(st, "w1", "0:1", "stable", "w", 1, NOW);
        assertNotNull(step);
        assertTrue(WorkoutCard.sameRevision(step.state.getJSONObject("cur"), "page-one"));
        cur.put("adpRev", "page-two");
        assertFalse(WorkoutCard.sameRevision(cur, "page-one"));
        assertTrue(WorkoutCard.sameRevision(cur, "page-two"));
        cur.remove("adpRev");
        assertTrue(WorkoutCard.sameRevision(cur, null));
        assertFalse(WorkoutCard.sameRevision(cur, "page-one"));
    }
}
