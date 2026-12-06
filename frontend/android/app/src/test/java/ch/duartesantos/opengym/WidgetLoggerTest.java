package ch.duartesantos.opengym;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.util.Collections;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

/** The widget's set buttons (lib/widget-logger.js writes the logger block they walk through). */
public class WidgetLoggerTest {
    private static JSONObject logger() throws Exception {
        return new JSONObject("{\"wid\":\"w1\",\"more\":true,\"labels\":{\"logSet\":\"Log set\",\"allDone\":\"All sets done\",\"openApp\":\"Open openGym\"},"
                + "\"sets\":[{\"k\":\"w1:0:1\",\"exId\":\"0025\",\"entryIdx\":0,\"setIdx\":1,\"name\":\"Bench\",\"line\":\"Set 2 of 3\",\"mode\":\"reps\","
                + "\"w\":{\"v\":[57.5,60,62.5],\"t\":[\"57.5 kg\",\"60 kg\",\"62.5 kg\"],\"i\":1},\"r\":{\"v\":8,\"step\":2}},"
                + "{\"k\":\"w1:1:0\",\"exId\":\"plank\",\"entryIdx\":1,\"setIdx\":0,\"name\":\"Plank\",\"line\":\"Set 1 of 1\",\"mode\":\"time\",\"sec\":{\"v\":30,\"step\":5}}]}");
    }

    private static JSONObject press(JSONObject lg, JSONObject state, String op, String eventId, long now, JSONObject[] event) {
        String identity = WidgetLogger.view(lg, WidgetLogger.stateFor(lg, state)).identity;
        return WidgetLogger.press(lg, state, identity, op, eventId, now, event);
    }

    @Test
    public void forecastRevealIsDraftAndLogConfirmsIt() throws Exception {
        JSONObject lg = logger();
        JSONObject row = lg.getJSONArray("sets").getJSONObject(0);
        row.put("sid", "bench").put("blankR", new JSONArray().put("set"));
        row.getJSONObject("r").put("step", 1).put("forecastR", 14);
        JSONObject[] event = new JSONObject[1];
        for (String op : new String[]{"r+", "r-"}) {
            JSONObject st = press(lg, null, op, "reveal", 0, null);
            assertEquals("14", WidgetLogger.view(lg, st).rText);
            press(lg, st, "log", "confirmed", 0, event);
            assertEquals(14, event[0].getInt("r"));
            assertFalse(event[0].has("blankR"));
            st = press(lg, st, "w+", "weight", 0, null);
            assertEquals("14", WidgetLogger.view(lg, st).rText);
        }
        JSONObject st = press(lg, null, "w+", "weight", 0, null);
        st = press(lg, st, "r+", "reveal", 0, null);
        assertEquals("8", WidgetLogger.view(lg, st).rText);
        press(lg, null, "log", "blank", 0, event);
        assertTrue(event[0].has("blankR"));
    }

    @Test
    public void logConfirmsTheScalarFallbackAtTheShownWeight() throws Exception {
        JSONObject lg = logger().put("unit", "kg").put("revision", "eight");
        JSONObject row = lg.getJSONArray("sets").getJSONObject(0);
        row.put("sid", "bench").put("blankR", new JSONArray().put("set"));
        row.getJSONObject("r").put("step", 1);
        JSONObject[] event = new JSONObject[1];
        JSONObject st = press(lg, null, "r-", "reveal", 1, null);
        assertEquals("8", WidgetLogger.view(lg, st).rText);
        press(lg, st, "log", "confirmed", 2, event);
        assertEquals(60, event[0].getDouble("w"), 0);
        assertEquals(8, event[0].getInt("r"));
        assertFalse(event[0].has("blankR"));
    }

    @Test
    public void refreshedHintKeepsOnlyTheSameRowsRepDraft() throws Exception {
        JSONObject lg = logger().put("unit", "kg").put("revision", "ten");
        JSONObject row = lg.getJSONArray("sets").getJSONObject(0);
        row.put("sid", "bench").put("blankR", new JSONArray().put("set"));
        row.getJSONObject("r").put("step", 1).put("v", 10);
        JSONObject st = press(lg, null, "r+", "reveal", 0, null);
        assertEquals("10", WidgetLogger.view(lg, st).rText);
        st = press(lg, st, "w+", "weight", 0, null);
        String oldButton = WidgetLogger.view(lg, st).identity;
        row.getJSONObject("r").put("v", 12);
        lg.put("revision", "twelve");
        JSONObject refreshed = WidgetLogger.stateFor(lg, st);
        assertEquals("10", WidgetLogger.view(lg, refreshed).rText);
        assertEquals("60 kg", WidgetLogger.view(lg, refreshed).wText);
        JSONObject[] event = new JSONObject[1];
        WidgetLogger.press(lg, refreshed, oldButton, "log", "stale", 1, event);
        assertNull(event[0]);
        press(lg, refreshed, "log", "current", 2, event);
        assertEquals(10, event[0].getInt("r"));
        assertEquals("bench", event[0].getString("sid"));
        row.put("sid", "replacement");
        assertEquals("", WidgetLogger.view(lg, WidgetLogger.stateFor(lg, st)).rText);
        row.remove("sid");
        assertEquals("", WidgetLogger.view(lg, WidgetLogger.stateFor(lg, st)).rText);
        row.put("sid", "bench");
        lg.put("unit", "lb");
        assertEquals("", WidgetLogger.view(lg, WidgetLogger.stateFor(lg, st)).rText);
    }

    @Test
    public void ordinaryForecastDraftKeepsItsRowIdentityAfterToggleAndRefresh() throws Exception {
        JSONObject lg = logger();
        JSONObject row = lg.getJSONArray("sets").getJSONObject(0);
        row.put("sid", "lift").put("blankR", new JSONArray().put("set"));
        row.getJSONObject("r").put("step", 1).put("forecastR", 14);
        JSONObject st = press(lg, null, "r+", "reveal", 0, null);
        row.remove("blankR"); row.getJSONObject("r").remove("forecastR");
        row.getJSONObject("w").put("i", 2);
        st = WidgetLogger.stateFor(lg, st);
        assertEquals("14", WidgetLogger.view(lg, st).rText);
        JSONObject[] event = new JSONObject[1];
        press(lg, st, "log", "confirm", 0, event);
        assertEquals("lift", event[0].getString("sid"));
        assertEquals(14, event[0].getInt("r"));
        row.remove("sid");
        press(lg, st, "log", "legacy", 0, event);
        assertEquals("lift", event[0].getString("sid"));
        row.put("sid", "replacement");
        assertEquals("8", WidgetLogger.view(lg, WidgetLogger.stateFor(lg, st)).rText);
    }

    @Test
    public void startsAtTheSnapshotsSet() throws Exception {
        WidgetLogger.View v = WidgetLogger.view(logger(), WidgetLogger.stateFor(logger(), null));
        assertEquals("Bench", v.name);
        assertEquals("60 kg", v.wText);
        assertEquals("8", v.rText);
        assertTrue(v.weight && v.reps);
        assertFalse(v.time || v.allDone);
    }

    @Test
    public void sideRepsStartBlankAndTheFirstStepRevealsTheSeedUnchanged() throws Exception {
        JSONObject lg = logger();
        JSONObject row = lg.getJSONArray("sets").getJSONObject(0);
        row.put("blankR", new JSONArray("[\"R\"]"));
        row.getJSONObject("r").put("sides", "R").put("open", 8);
        assertEquals("", WidgetLogger.view(lg, null).rText);
        JSONObject[] event = new JSONObject[1];
        WidgetLogger.press(lg, null, null, "log", "blank", 0L, event);
        assertEquals("R", event[0].getJSONArray("blankR").getString(0));
        assertFalse("an untouched blank sends no count; blankR is its zero", event[0].has("r"));
        assertEquals("R", event[0].getString("rSides"));
        assertFalse("an untouched blank does not send the other limb's weight", event[0].has("w"));
        JSONObject state = WidgetLogger.press(lg, null, null, "r+", "reveal", 0L, null);
        assertEquals("8", WidgetLogger.view(lg, state).rText);
        assertEquals("8", WidgetLogger.view(lg, WidgetLogger.press(lg, null, null, "r-", "reveal-minus", 0L, null)).rText);
        WidgetLogger.press(lg, state, null, "log", "revealed", 0L, event);
        assertEquals("R", event[0].getString("rSides"));
        assertFalse("a reveal alone is not a numeric edit", event[0].has("r"));
        assertFalse(event[0].has("blankR"));
        state = WidgetLogger.press(lg, state, null, "r+", "edit", 0L, null);
        assertEquals("9", WidgetLogger.view(lg, state).rText);
        WidgetLogger.press(lg, state, null, "log", "actual", 0L, event);
        assertEquals("R", event[0].getString("rSides"));
        assertEquals(9, event[0].getInt("r"));
        assertFalse(event[0].has("blankR"));
    }

    @Test
    public void sideSelectionRefreshPreservesWeightButNotAnotherSidesDraft() throws Exception {
        JSONObject lg = logger();
        JSONObject row = lg.getJSONArray("sets").getJSONObject(0).put("sid", "lift");
        row.put("blankR", new JSONArray("[\"L\",\"R\"]"));
        row.getJSONObject("r").put("sides", "LR").put("open", 12);
        JSONObject st = press(lg, null, "w+", "weight", 0, null);
        st = press(lg, st, "r+", "reveal", 0, null);
        st = press(lg, st, "r+", "edit", 0, null);
        assertEquals("14", WidgetLogger.view(lg, st).rText);

        // The phone enters L: same row, only R remains blank.
        row.put("blankR", new JSONArray("[\"R\"]"));
        row.getJSONObject("r").put("sides", "R").put("open", 8);
        st = WidgetLogger.stateFor(lg, st);
        assertEquals("62.5 kg", WidgetLogger.view(lg, st).wText);
        assertEquals("", WidgetLogger.view(lg, st).rText);
        st = press(lg, st, "r-", "reveal-right", 0, null);
        st = press(lg, st, "r+", "edit-right", 0, null);
        assertEquals("9", WidgetLogger.view(lg, WidgetLogger.stateFor(lg, st)).rText);
        JSONObject[] event = new JSONObject[1];
        press(lg, st, "log", "actual", 0, event);
        assertEquals("lift", event[0].getString("sid"));
        assertEquals("R", event[0].getString("rSides"));
        assertEquals(9, event[0].getInt("r"));
        assertEquals(62.5, event[0].getDouble("w"), 1e-9);
    }

    @Test
    public void aWeightSteppedFrom65IsNotReinterpretedOnTheOpenRightLadder() throws Exception {
        JSONObject lg = logger();
        JSONObject row = lg.getJSONArray("sets").getJSONObject(0).put("sid", "late-pair");
        row.put("w", new JSONObject("{\"v\":[62.5,65,67.5,70,72.5],\"t\":[\"62.5 kg\",\"65 kg\",\"67.5 kg\",\"70 kg\",\"72.5 kg\"],\"i\":1}"));
        JSONObject draft = press(lg, null, "w+", "left", 1, null);
        assertEquals("67.5 kg", WidgetLogger.view(lg, draft).wText);

        JSONObject right = logger();
        JSONObject open = right.getJSONArray("sets").getJSONObject(0).put("sid", "late-pair");
        open.put("w", new JSONObject("{\"v\":[57.5,60,62.5,65,67.5],\"t\":[\"57.5 kg\",\"60 kg\",\"62.5 kg\",\"65 kg\",\"67.5 kg\"],\"i\":1}"));
        open.getJSONObject("r").put("sides", "R").put("open", 9);
        JSONObject refreshed = WidgetLogger.stateFor(right, draft);
        assertEquals("60 kg", WidgetLogger.view(right, refreshed).wText);
        JSONObject[] event = new JSONObject[1];
        press(right, draft, "log", "untouched", 2, event);
        assertFalse(event[0].has("w"));
        refreshed = press(right, refreshed, "w+", "right", 3, null);
        for (int i = 0; i < 9; i++) refreshed = press(right, refreshed, "r-", "down", 4, null);
        press(right, refreshed, "log", "right-log", 5, event);
        assertEquals("late-pair", event[0].getString("sid"));
        assertEquals("R", event[0].getString("rSides"));
        assertEquals(62.5, event[0].getDouble("w"), 0);
        assertEquals(0, event[0].getInt("r"));
    }

    @Test
    public void revealingPairDoesNotReplaceItsAsymmetricReps() throws Exception {
        JSONObject lg = logger();
        JSONObject row = lg.getJSONArray("sets").getJSONObject(0).put("sid", "lift");
        row.put("blankR", new JSONArray("[\"L\",\"R\"]"));
        row.getJSONObject("r").put("sides", "LR").put("open", 12);
        for (String op : new String[]{"r+", "r-"}) {
            JSONObject st = press(lg, null, op, "reveal", 0, null);
            assertEquals("12", WidgetLogger.view(lg, st).rText);
            JSONObject[] event = new JSONObject[1];
            press(lg, st, "log", "revealed", 0, event);
            assertEquals("lift", event[0].getString("sid"));
            assertEquals("LR", event[0].getString("rSides"));
            assertFalse(event[0].has("r"));
            assertFalse(event[0].has("blankR"));
            st = press(lg, st, op, "edit", 0, null);
            press(lg, st, "log", "edited", 0, event);
            assertEquals("LR", event[0].getString("rSides"));
            assertEquals("r+".equals(op) ? 14 : 10, event[0].getInt("r"));
        }
    }

    @Test
    public void togglingHideKeepsTheDraftForTheSameSet() throws Exception {
        JSONObject lg = logger();
        JSONObject row = lg.getJSONArray("sets").getJSONObject(0);
        JSONObject st = press(lg, null, "w+", "weight", 0, null);
        st = press(lg, st, "r+", "reps", 0, null);
        row.put("sid", "lift").put("blankR", new JSONArray().put("L").put("R"));
        row.getJSONObject("r").put("sides", "LR").put("open", 8);
        st = WidgetLogger.stateFor(lg, st);
        assertEquals("62.5 kg", WidgetLogger.view(lg, st).wText);
        assertEquals("10", WidgetLogger.view(lg, st).rText);
        row.remove("sid"); row.remove("blankR"); row.getJSONObject("r").remove("sides"); row.getJSONObject("r").remove("open");
        st = WidgetLogger.stateFor(lg, st);
        assertEquals("10", WidgetLogger.view(lg, st).rText);
        row.put("sid", "replacement");
        assertEquals("60 kg", WidgetLogger.view(lg, WidgetLogger.stateFor(lg, st)).wText);
    }

    @Test
    public void aSingleSideDraftStaysOnThatSideWhenHidingIsTurnedOff() throws Exception {
        JSONObject lg = logger();
        JSONObject row = lg.getJSONArray("sets").getJSONObject(0);
        row.put("sid", "lift").put("blankR", new JSONArray().put("R"));
        row.getJSONObject("r").put("sides", "R").put("open", 8);
        JSONObject st = press(lg, null, "r+", "reveal", 0, null);
        row.remove("sid"); row.remove("blankR"); row.getJSONObject("r").remove("sides"); row.getJSONObject("r").remove("open"); row.getJSONObject("r").put("v", 15);
        st = WidgetLogger.stateFor(lg, st);
        assertEquals("8", WidgetLogger.view(lg, st).rText);
        st = press(lg, st, "r+", "edit", 0, null);
        JSONObject[] event = new JSONObject[1];
        press(lg, st, "log", "log", 0, event);
        assertEquals("R", event[0].getString("rSides"));
        assertEquals("lift", event[0].getString("sid"));
        assertEquals(9, event[0].getInt("r"));
    }

    @Test
    public void aBlankSteppedDownToAnActualZeroIsNoLongerBlank() throws Exception {
        JSONObject lg = logger();
        JSONObject row = lg.getJSONArray("sets").getJSONObject(0);
        row.put("blankR", new JSONArray("[\"set\"]"));
        row.getJSONObject("r").put("open", 8);
        JSONObject[] event = new JSONObject[1];
        JSONObject state = WidgetLogger.press(lg, null, null, "r+", "reveal", 0L, null);
        for (int i = 0; i < 8; i++) state = WidgetLogger.press(lg, state, null, "r-", "down", 0L, null);
        assertEquals("0", WidgetLogger.view(lg, state).rText);
        WidgetLogger.press(lg, state, null, "log", "zero", 0L, event);
        assertEquals(0, event[0].getInt("r"));
        assertFalse(event[0].has("blankR"));
    }
    @Test
    public void buttonsWalkTheListsAndStopAtTheEnds() throws Exception {
        JSONObject lg = logger();
        JSONObject st = press(lg, null, "w+", "x", 0, null);
        st = press(lg, st, "w+", "x", 0, null);
        assertEquals("62.5 kg", WidgetLogger.view(lg, st).wText);
        st = press(lg, st, "r-", "x", 0, null);
        assertEquals("6", WidgetLogger.view(lg, st).rText);
        for (int i = 0; i < 9; i++) st = press(lg, st, "r-", "x", 0, null);
        assertEquals("0", WidgetLogger.view(lg, st).rText);
    }

    @Test
    public void logSetQueuesTheNumbersAndMovesOn() throws Exception {
        JSONObject lg = logger();
        JSONObject st = press(lg, null, "w-", "x", 0, null);
        JSONObject[] ev = new JSONObject[1];
        st = press(lg, st, "log", "ev1", 1234, ev);
        assertNotNull(ev[0]);
        assertEquals("ev1", ev[0].getString("id"));
        assertEquals("setDone", ev[0].getString("type"));
        assertEquals("w1", ev[0].getString("wid"));
        assertEquals(1, ev[0].getInt("setIdx"));
        assertEquals(57.5, ev[0].getDouble("w"), 1e-9);
        assertEquals(8, ev[0].getInt("r"));
        assertEquals(1234, ev[0].getLong("at"));
        WidgetLogger.View v = WidgetLogger.view(lg, st);
        assertEquals("Plank", v.name);
        assertTrue(v.time);
        assertEquals("30 s", v.secText);
        st = press(lg, st, "s-", "x", 0, null);
        st = press(lg, st, "s-", "x", 0, null);
        st = press(lg, st, "s-", "x", 0, null);
        st = press(lg, st, "s-", "x", 0, null);
        st = press(lg, st, "s-", "x", 0, null);
        st = press(lg, st, "s-", "x", 0, null);
        assertEquals("5 s", WidgetLogger.view(lg, st).secText);
        ev[0] = null;
        st = press(lg, st, "log", "ev2", 0, ev);
        assertEquals(5, ev[0].getInt("sec"));
        assertFalse(ev[0].has("w"));
        WidgetLogger.View done = WidgetLogger.view(lg, st);
        assertTrue(done.allDone);
        assertEquals("Open openGym", done.allDoneText);
        // Nothing left to log: Log set does nothing more.
        ev[0] = null;
        press(lg, st, "log", "ev3", 0, ev);
        assertNull(ev[0]);
    }

    private static JSONObject zeroLogger() throws Exception {
        return new JSONObject("{\"wid\":\"w1\",\"labels\":{},\"sets\":[{\"k\":\"w1:0:0\",\"exId\":\"0025\",\"entryIdx\":0,\"setIdx\":0,"
                + "\"name\":\"Assisted pull-up\",\"line\":\"Set 1 of 1\",\"mode\":\"reps\","
                + "\"w\":{\"v\":[0,2.5,5],\"t\":[\"0 kg\",\"2.5 kg\",\"5 kg\"],\"i\":1},\"r\":{\"v\":8,\"step\":1}}]}");
    }

    @Test
    public void aDefaultZeroIsNotProofAndAPositiveStartStaysUnmarked() throws Exception {
        JSONObject[] out = new JSONObject[1];
        JSONObject lg = zeroLogger();
        lg.getJSONArray("sets").getJSONObject(0).getJSONObject("w").put("i", 0);
        press(lg, null, "log", "ev1", 0, out);
        assertEquals(0, out[0].getDouble("w"), 1e-9);
        assertFalse(out[0].has("zeroEntered"));
        out[0] = null;
        press(zeroLogger(), null, "log", "ev2", 0, out);
        assertEquals(2.5, out[0].getDouble("w"), 1e-9);
        assertFalse(out[0].has("zeroEntered"));
    }

    @Test
    public void anEnteredZeroIsSentAndSteppingAwayClearsIt() throws Exception {
        JSONObject lg = zeroLogger();
        JSONObject st = press(lg, null, "w-", "x", 0, null);
        JSONObject[] out = new JSONObject[1];
        press(lg, st, "log", "ev1", 1, out);
        assertEquals(0, out[0].getDouble("w"), 1e-9);
        assertTrue(out[0].getBoolean("zeroEntered"));
        // Moving back up to a real load drops the proof.
        JSONObject up = press(lg, st, "w+", "x", 0, null);
        out[0] = null;
        press(lg, up, "log", "ev2", 2, out);
        assertEquals(2.5, out[0].getDouble("w"), 1e-9);
        assertFalse(out[0].has("zeroEntered"));
    }

    @Test
    public void logSetCarriesTheRowsProvenance() throws Exception {
        JSONObject lg = new JSONObject("{\"wid\":\"w1\",\"unit\":\"kg\",\"labels\":{},\"sets\":[{\"k\":\"w1:0:0\",\"sid\":\"set-a\",\"exId\":\"0025\",\"entryIdx\":0,\"setIdx\":0,"
                + "\"name\":\"Bench\",\"line\":\"Set 1 of 1\",\"mode\":\"reps\",\"bw\":true,\"rir\":1.5,\"rpe\":8,"
                + "\"w\":{\"v\":[57.5,60],\"t\":[\"57.5 kg\",\"60 kg\"],\"i\":1},\"r\":{\"v\":8,\"step\":1}}]}");
        JSONObject[] out = new JSONObject[1];
        press(lg, null, "log", "ev1", 1234, out);
        assertEquals("set-a", out[0].getString("sid"));
        assertEquals("kg", out[0].getString("unit"));
        assertEquals(1.5, out[0].getDouble("rir"), 1e-9);
        assertEquals(8, out[0].getDouble("rpe"), 1e-9);
    }

    @Test
    public void aNewFirstRowOrUnitStartsTheDraftOver() throws Exception {
        JSONObject lg = logger();
        lg.put("unit", "kg");
        lg.getJSONArray("sets").getJSONObject(0).put("sid", "set-a");
        JSONObject st = press(lg, null, "w+", "x", 0, null);
        assertEquals(2, st.getInt("wi"));

        JSONObject moved = new JSONObject(lg.toString());
        moved.getJSONArray("sets").getJSONObject(0).put("sid", "set-b");
        assertEquals(0, WidgetLogger.stateFor(moved, st).getInt("pos"));
        assertFalse(WidgetLogger.stateFor(moved, st).has("wi"));

        JSONObject switched = new JSONObject(lg.toString());
        switched.put("unit", "lb");
        assertEquals(0, WidgetLogger.stateFor(switched, st).getInt("pos"));

        JSONObject reshaped = new JSONObject(lg.toString());
        reshaped.getJSONArray("sets").getJSONObject(0).put("mode", "time");
        assertEquals(0, WidgetLogger.stateFor(reshaped, st).getInt("pos"));
        JSONObject bodyweight = new JSONObject(lg.toString());
        bodyweight.getJSONArray("sets").getJSONObject(0).put("bw", true);
        assertEquals(0, WidgetLogger.stateFor(bodyweight, st).getInt("pos"));
    }

    @Test
    public void capturedZeroIntentAndChangedRevision() throws Exception {
        JSONObject lg = zeroLogger();
        JSONObject row = lg.getJSONArray("sets").getJSONObject(0);
        row.getJSONObject("w").put("i", 0);
        row.put("zeroIntent", true);
        lg.put("revision", "first");
        JSONObject[] out = new JSONObject[1];
        press(lg, null, "log", "ev", 1, out);
        assertTrue(out[0].getBoolean("zeroEntered"));
        JSONObject st = press(lg, null, "w+", "x", 0, null);
        JSONObject changed = new JSONObject(lg.toString());
        changed.put("revision", "changed");
        assertFalse(WidgetLogger.stateFor(changed, st).has("wi"));
    }

    @Test
    public void aNewSnapshotStartsOver() throws Exception {
        JSONObject lg = logger();
        JSONObject st = press(lg, null, "log", "e", 0, new JSONObject[1]);
        JSONObject next = new JSONObject(lg.toString());
        JSONArray sets = next.getJSONArray("sets");
        sets.remove(0);
        next.put("sets", sets);
        WidgetLogger.View v = WidgetLogger.view(next, WidgetLogger.stateFor(next, st));
        assertEquals("Plank", v.name);
        assertEquals(0, WidgetLogger.stateFor(next, st).getInt("pos"));
    }

    @Test
    public void theQueueKeepsTheNewestAndDropsAcked() throws Exception {
        JSONArray q = new JSONArray();
        for (int i = 0; i < WidgetLogger.EVENTS_MAX + 5; i++) q = WidgetLogger.append(q, new JSONObject().put("id", "e" + i));
        assertEquals(WidgetLogger.EVENTS_MAX, q.length());
        assertEquals("e5", q.getJSONObject(0).getString("id"));
        q = WidgetLogger.without(q, Collections.singleton("e5"));
        assertEquals("e6", q.getJSONObject(0).getString("id"));
    }
    @Test
    public void staleRenderedAdpActionsCannotMutateReplacementOrNextRow() throws Exception {
        JSONObject lg = logger().put("revision", "original");
        JSONObject row = lg.getJSONArray("sets").getJSONObject(0);
        row.put("sid", "row-a");
        JSONObject initial = WidgetLogger.stateFor(lg, null);
        String id = WidgetLogger.view(lg, initial).identity;
        assertNotNull(id);
        JSONObject[] out = new JSONObject[1];

        JSONObject replaced = new JSONObject(lg.toString());
        replaced.getJSONArray("sets").getJSONObject(0).put("sid", "row-b");
        JSONObject rejected = WidgetLogger.press(replaced, initial, id, "log", "stale", 1, out);
        assertNull(out[0]);
        assertEquals(0, rejected.getInt("pos"));
        assertFalse(WidgetLogger.press(replaced, initial, id, "w+", "stale", 1, out).has("wi"));

        JSONObject changed = new JSONObject(lg.toString()).put("revision", "changed-ladder");
        assertFalse(WidgetLogger.press(changed, initial, id, "w-", "stale", 1, out).has("wi"));
        assertNull(out[0]);
        // Two rapid steps on this same rendered row are still ordinary local edits.
        JSONObject st = WidgetLogger.press(lg, initial, id, "r+", "step", 2, out);
        st = WidgetLogger.press(lg, st, id, "r+", "step", 3, out);
        assertEquals(12, WidgetLogger.reps(row, st));
        assertEquals(id, WidgetLogger.view(lg, st).identity);
        st = WidgetLogger.press(lg, st, id, "log", "correct", 4, out);
        assertEquals("row-a", out[0].getString("sid"));
        assertEquals(12, out[0].getInt("r"));
        out[0] = null;
        assertEquals(1, WidgetLogger.press(lg, st, id, "log", "duplicate", 5, out).getInt("pos"));
        assertNull(out[0]);
        assertFalse(WidgetLogger.press(lg, st, id, "s+", "stale", 6, out).has("sec"));
        String next = WidgetLogger.view(lg, st).identity;
        assertNotNull(next);
        assertFalse(id.equals(next));
        WidgetLogger.press(lg, st, next, "log", "next", 7, out);
        assertEquals("plank", out[0].getString("exId"));
    }

    @Test
    public void legacyActionsStayOrdinaryButCannotLogAnAdpSnapshot() throws Exception {
        JSONObject ordinary = logger();
        JSONObject adp = new JSONObject(ordinary.toString()).put("revision", "adp");
        JSONObject[] out = new JSONObject[1];
        WidgetLogger.press(adp, null, null, "log", "old", 1, out);
        assertNull(out[0]);
        WidgetLogger.press(ordinary, null, null, "log", "ordinary", 2, out);
        assertNotNull(out[0]);
        out[0] = null;
        String id = WidgetLogger.view(adp, WidgetLogger.stateFor(adp, null)).identity;
        WidgetLogger.press(ordinary, null, id, "log", "stale-adp", 3, out);
        assertNull(out[0]);
    }
}
