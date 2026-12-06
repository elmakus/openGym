package ch.duartesantos.opengym;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Logging a set from the Home Screen widget (v1.4.5): the widget's own copy of the set it shows,
 * and what its buttons do to it. The app hands the widget the running workout's next sets in the
 * snapshot (`logger`, lib/widget-logger.js), each with what − and + walk through: a list of
 * weights already on the exercise's step, the dumbbells or the stack you own, reps with their step
 * (2 on a per-side exercise), seconds for a hold. So nothing here knows about plates or units; it
 * only moves along those lists.
 *
 * The state is { base, pos, wi, r, sec, ze }: `base` is the key of the snapshot's first set it was
 * made from (a new snapshot, one the app wrote after applying the taps, starts over), `pos` the set
 * shown, the rest the numbers changed on it, absent while untouched (`ze`: the weight was stepped
 * to 0). Log set queues an event for the app, with the row's `sid`, the snapshot's `unit` and the
 * set's numeric rating carried with it, `zeroEntered` only for a
 * weight it stepped to 0, and moves on to the next set. Pure: OpenGymWidgetProvider draws,
 * WidgetActionReceiver stores; tested in WidgetLoggerTest.
 */
final class WidgetLogger {
    private WidgetLogger() {}

    static final String STATE = "logger_state";
    static final String EVENTS = "widget_events";
    static final int EVENTS_MAX = 200;

    /** What one shape of the widget draws. */
    static final class View {
        String name = "", line = "", wText = "", rText = "", secText = "", wLabel = "", rLabel = "", secLabel = "";
        boolean weight, reps, time, allDone;
        String identity;
        String logSet = "Log set", allDoneText = "", less = "-", more = "+";
    }

    static JSONObject loggerOf(JSONObject snap) {
        if (snap == null) return null;
        JSONObject lg = snap.optJSONObject("logger");
        if (lg == null || lg.optJSONArray("sets") == null) return null;
        return lg;
    }

    private static JSONArray sets(JSONObject lg) {
        JSONArray a = lg == null ? null : lg.optJSONArray("sets");
        return a == null ? new JSONArray() : a;
    }

    private static String rowKey(JSONObject lg, JSONObject set) {
        return (lg == null ? "" : lg.optString("wid", "")) + "|" + (set == null ? "" : set.optString("k", ""))
                + "|" + (lg == null ? "" : lg.optString("unit", ""))
                + "|" + (set == null ? "" : set.optString("mode", ""))
                + "|" + (set != null && set.optBoolean("bw", false) ? "1" : "0");
    }

    /** The state for this logger: the stored one while it was made from the same snapshot, else a fresh one. */
    static JSONObject stateFor(JSONObject lg, JSONObject stored) {
        JSONObject first = sets(lg).optJSONObject(0);
        String base = rowKey(lg, first) + "|" + (lg == null ? "" : lg.optString("revision", ""));
        String sid = first == null ? "" : first.optString("sid", "");
        try {
            if (stored != null && base.equals(stored.optString("base", null))
                    && (sid.isEmpty() || !stored.has("baseSid") || sid.equals(stored.optString("baseSid")))) {
                JSONObject st = new JSONObject(stored.toString());
                if (!sid.isEmpty()) st.put("baseSid", sid);
                JSONObject set = currentSet(lg, st);
                // Ticking one limb can change which load the same list index names.
                if (st.has("wi") && !weightLadder(set).equals(st.optString("wLadder"))) {
                    st.remove("wi");
                    st.remove("wLadder");
                    st.remove("ze");
                }
                // A phone edit can change which sides the rep draft belongs to, without changing the set.
                String rowSid = set == null ? "" : set.optString("sid", "");
                if (st.has("rDraftKey")) {
                    if (!st.optString("rDraftKey").equals(repDraftKey(lg, set, st))
                            || (!rowSid.isEmpty() && st.has("rDraftSid") && !rowSid.equals(st.optString("rDraftSid")))) {
                        st.remove("r");
                        st.remove("rRevealed");
                        st.remove("rDraftKey");
                        st.remove("rDraftSid");
                    } else if (!rowSid.isEmpty()) st.put("rDraftSid", rowSid);
                }
                return st;
            }
            JSONObject s = new JSONObject();
            s.put("base", base);
            if (!sid.isEmpty()) s.put("baseSid", sid);
            s.put("pos", 0);
            // A revision invalidates the position, ladders and buttons. Only reps already shown
            // for the identified row now at the front can survive that reset.
            if (stored != null && stored.has("r") && !sid.isEmpty() && sid.equals(stored.optString("rDraftSid"))
                    && !lg.optString("wid").isEmpty() && repDraftKey(lg, first, stored).equals(stored.optString("rDraftKey", null))) {
                s.put("r", stored.getInt("r"));
                s.put("rDraftSid", sid);
                s.put("rDraftKey", stored.getString("rDraftKey"));
                if (stored.optBoolean("rRevealed")) s.put("rRevealed", true);
            }
            return s;
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    static JSONObject currentSet(JSONObject lg, JSONObject state) {
        JSONArray s = sets(lg);
        int pos = state == null ? 0 : state.optInt("pos", 0);
        return pos >= 0 && pos < s.length() ? s.optJSONObject(pos) : null;
    }

    private static String repPrefix(JSONObject lg, JSONObject set) {
        return rowKey(lg, set) + "|" + set.optString("exId") + "|" + set.optJSONObject("r").optInt("step", 1) + ":";
    }

    private static String repSides(JSONObject lg, JSONObject set, JSONObject state) {
        JSONObject r = set == null ? null : set.optJSONObject("r");
        if (r == null) return "";
        String sides = r.optString("sides", "");
        if (!sides.isEmpty() || state == null) return sides;
        // Keep a single-side draft scoped to that side if hiding is switched off before Log.
        String key = state.optString("rDraftKey", ""), prefix = repPrefix(lg, set);
        return key.equals(prefix + "L") ? "L" : key.equals(prefix + "R") ? "R" : "";
    }

    private static String repDraftKey(JSONObject lg, JSONObject set, JSONObject state) {
        JSONObject r = set == null ? null : set.optJSONObject("r");
        if (r == null) return "";
        String sides = repSides(lg, set, state);
        if (sides.isEmpty()) sides = r.optInt("step", 1) == 2 ? "LR" : "set";
        return repPrefix(lg, set) + sides;
    }

    // The existing snapshot base includes the ADP revision. Position changes only on Log set,
    // so repeated +/- on the same row work but an old button cannot log the following row.
    static String actionIdentity(JSONObject lg, JSONObject st) {
        JSONObject set = currentSet(lg, st);
        if (lg == null || !lg.has("revision") || set == null) return null;
        return st.optString("base") + "|" + st.optInt("pos", 0) + "|" + set.optString("sid", "");
    }

    static int weightIndex(JSONObject set, JSONObject state) {
        JSONObject w = set == null ? null : set.optJSONObject("w");
        if (w == null) return -1;
        JSONArray v = w.optJSONArray("v");
        int n = v == null ? 0 : v.length();
        if (n == 0) return -1;
        int i = state != null && state.has("wi") ? state.optInt("wi") : w.optInt("i", 0);
        return Math.max(0, Math.min(n - 1, i));
    }

    private static String weightLadder(JSONObject set) {
        JSONObject w = set == null ? null : set.optJSONObject("w");
        return w == null ? "" : w.optInt("i", 0) + ":" + w.optJSONArray("v");
    }

    static int reps(JSONObject set, JSONObject state) {
        JSONObject r = set == null ? null : set.optJSONObject("r");
        if (r == null) return -1;
        if (state != null && state.has("r")) return Math.max(0, state.optInt("r"));
        return blankReps(set, state) ? 0 : Math.max(0, r.optInt("open", r.optInt("v", 0)));
    }

    private static boolean blankReps(JSONObject set, JSONObject state) {
        if (state != null && (state.has("r") || state.optBoolean("rRevealed"))) return false;
        JSONArray keys = set.optJSONArray("blankR");
        return keys != null && keys.length() > 0;
    }

    static int seconds(JSONObject set, JSONObject state) {
        JSONObject s = set == null ? null : set.optJSONObject("sec");
        if (s == null) return -1;
        return Math.max(0, state != null && state.has("sec") ? state.optInt("sec") : s.optInt("v", 0));
    }

    /** What the widget shows for this logger and state. */
    static View view(JSONObject lg, JSONObject state) {
        View v = new View();
        JSONObject labels = lg == null ? null : lg.optJSONObject("labels");
        if (labels != null) {
            v.logSet = labels.optString("logSet", v.logSet);
            v.allDoneText = labels.optString("allDone", "");
            v.less = labels.optString("less", v.less);
            v.more = labels.optString("more", v.more);
        }
        JSONObject set = currentSet(lg, state);
        if (set == null) {
            v.allDone = true;
            // Sets are left that the widget does not carry (a cardio set, or many taps): the app's.
            if (lg != null && lg.optBoolean("more", false) && labels != null) v.allDoneText = labels.optString("openApp", v.allDoneText);
            return v;
        }
        v.identity = actionIdentity(lg, state);
        v.name = set.optString("name", "");
        v.line = set.optString("line", "");
        // The lines picked for the widget in the app's live widget builder (lib/widget-logger.js info).
        String info = set.optString("info", "");
        if (!info.isEmpty()) v.line = v.line.isEmpty() ? info : v.line + " \u00b7 " + info;
        int wi = weightIndex(set, state);
        if (wi >= 0) {
            v.weight = true;
            JSONArray t = set.optJSONObject("w").optJSONArray("t");
            v.wText = t != null && wi < t.length() ? t.optString(wi, "") : "";
            v.wLabel = set.optString("wLabel", "");
        }
        int r = reps(set, state);
        if (r >= 0) {
            v.reps = true;
            v.rText = blankReps(set, state) ? "" : Integer.toString(r);
            v.rLabel = set.optString("rLabel", "");
            String sides = repSides(lg, set, state);
            if (sides.length() == 1 && !set.optJSONObject("r").has("sides")) v.rLabel += " \u00b7 " + sides;
        }
        int sec = seconds(set, state);
        if (sec >= 0) {
            v.time = true;
            v.secText = sec + " s";
            v.secLabel = set.optString("secLabel", "");
        }
        return v;
    }

    /**
     * One button: "w-", "w+", "r-", "r+", "s-", "s+" change the numbers, "log" queues the set and
     * moves on. Returns the new state; `event` (when given and the button was Log set) gets the event.
     */
    static JSONObject press(JSONObject lg, JSONObject state, String identity, String op, String eventId, long now, JSONObject[] event) {
        JSONObject st = stateFor(lg, state);
        JSONObject set = currentSet(lg, st);
        if (set == null || op == null || !java.util.Objects.equals(identity, actionIdentity(lg, st))) return st;
        try {
            switch (op) {
                case "w-": case "w+": {
                    int i = weightIndex(set, st);
                    if (i < 0) break;
                    JSONArray v = set.optJSONObject("w").optJSONArray("v");
                    int n = v == null ? 0 : v.length();
                    if (n == 0) break;
                    int j = Math.max(0, Math.min(n - 1, i + ("w+".equals(op) ? 1 : -1)));
                    st.put("wi", j);
                    st.put("wLadder", weightLadder(set));
                    // The ladder's own 0 is a default; only a step that lands on 0 proves it.
                    if (j != i) {
                        if (v.optDouble(j) == 0) st.put("ze", true);
                        else st.remove("ze");
                    }
                    break;
                }
                case "r-": case "r+": {
                    int r = reps(set, st);
                    if (r < 0) break;
                    JSONObject spec = set.optJSONObject("r");
                    String sides = repSides(lg, set, st);
                    int step = sides.isEmpty() ? Math.max(1, spec.optInt("step", 1)) : sides.length();
                    boolean blank = blankReps(set, st);
                    int forecast = spec.optInt("forecastR", 0);
                    JSONObject weight = set.optJSONObject("w");
                    if (blank && forecast > 0 && !set.optString("sid").isEmpty() &&
                            weight != null && weightIndex(set, st) == weight.optInt("i", -1)) {
                        st.put("r", forecast);
                        st.remove("rRevealed");
                    } else if (blank) {
                        st.put("r", Math.max(0, spec.optInt("open", spec.optInt("v", 0))));
                        // A side seed is not a numeric edit of the independent phone counts.
                        if (!sides.isEmpty()) st.put("rRevealed", true);
                    } else {
                        st.put("r", Math.max(0, r + ("r+".equals(op) ? step : -step)));
                        st.remove("rRevealed");
                    }
                    String key = repDraftKey(lg, set, st);
                    if (!key.isEmpty()) {
                        st.put("rDraftKey", key);
                        if (set.has("sid")) st.put("rDraftSid", set.optString("sid"));
                    }
                    break;
                }
                case "s-": case "s+": {
                    int s = seconds(set, st);
                    if (s < 0) break;
                    int step = Math.max(1, set.optJSONObject("sec").optInt("step", 5));
                    st.put("sec", Math.max(step, s + ("s+".equals(op) ? step : -step)));
                    break;
                }
                case "log": {
                    JSONObject ev = new JSONObject();
                    ev.put("id", eventId);
                    ev.put("type", "setDone");
                    ev.put("src", "widget");
                    ev.put("wid", lg.optString("wid", ""));
                    ev.put("exId", set.optString("exId", ""));
                    ev.put("entryIdx", set.optInt("entryIdx"));
                    ev.put("setIdx", set.optInt("setIdx"));
                    // The row's own id and the unit its numbers are stored in: a late tick
                    // still means the row it named, in the unit it showed.
                    String sides = repSides(lg, set, st);
                    String sid = set.optString("sid", "");
                    if (!sid.isEmpty()) ev.put("sid", sid);
                    else if (st.has("rDraftSid")) ev.put("sid", st.optString("rDraftSid"));
                    String unit = set.optString("unit", lg.optString("unit", ""));
                    if (!unit.isEmpty()) ev.put("unit", unit);
                    if (set.has("rir") && !set.isNull("rir")) {
                        double rir = set.optDouble("rir", Double.NaN);
                        if (!Double.isNaN(rir)) ev.put("rir", rir);
                    }
                    if (set.has("rpe") && !set.isNull("rpe")) {
                        double rpe = set.optDouble("rpe", Double.NaN);
                        if (!Double.isNaN(rpe)) ev.put("rpe", rpe);
                    }
                    int wi = weightIndex(set, st);
                    if (wi >= 0 && (sides.isEmpty() || st.has("wi"))) {
                        double w = set.optJSONObject("w").optJSONArray("v").optDouble(wi);
                        ev.put("w", w);
                        if (w == 0 && (st.optBoolean("ze", false) || set.optBoolean("zeroIntent", false))) ev.put("zeroEntered", true);
                    }
                    int r = reps(set, st);
                    if (r >= 0) {
                        if (!sides.isEmpty()) ev.put("rSides", sides);
                        if (!st.optBoolean("rRevealed") && (sides.isEmpty() || st.has("r"))) ev.put("r", r);
                        if (blankReps(set, st)) ev.put("blankR", set.optJSONArray("blankR"));
                    }
                    int sec = seconds(set, st);
                    if (sec >= 0) ev.put("sec", sec);
                    ev.put("at", now);
                    if (event != null && event.length > 0) event[0] = ev;
                    st.put("pos", st.optInt("pos", 0) + 1);
                    st.remove("wi");
                    st.remove("wLadder");
                    st.remove("r");
                    st.remove("rRevealed");
                    st.remove("rDraftKey");
                    st.remove("rDraftSid");
                    st.remove("sec");
                    st.remove("ze");
                    break;
                }
                default:
                    break;
            }
        } catch (Exception e) {
            // A malformed snapshot: the widget stays as it was.
        }
        return st;
    }

    /** The queue with `ev` added, oldest first, keeping the newest EVENTS_MAX. */
    static JSONArray append(JSONArray queue, JSONObject ev) {
        JSONArray out = new JSONArray();
        int from = queue == null ? 0 : Math.max(0, queue.length() + 1 - EVENTS_MAX);
        if (queue != null) for (int i = from; i < queue.length(); i++) out.put(queue.opt(i));
        out.put(ev);
        return out;
    }

    /** The queue without the events the app acknowledged. */
    static JSONArray without(JSONArray queue, java.util.Set<String> ids) {
        JSONArray out = new JSONArray();
        if (queue == null) return out;
        for (int i = 0; i < queue.length(); i++) {
            JSONObject ev = queue.optJSONObject(i);
            if (ev != null && !ids.contains(ev.optString("id", ""))) out.put(ev);
        }
        return out;
    }
}
