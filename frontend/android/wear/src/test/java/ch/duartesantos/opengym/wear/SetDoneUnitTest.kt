package ch.duartesantos.opengym.wear

import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

/** A setDone keeps the unit its weight was shown in, not whatever unit the phone uses when it reads it. */
class SetDoneUnitTest {
    private fun row(w: Double = 60.0, r: Double = 8.0, done: Boolean = false, at: Double? = null) =
        SetRow(w = w, r = r, done = done, at = at)

    private fun entry(id: String = "b", unit: String? = null, done: Boolean = false) =
        Entry(id, "Bench", sets = listOf(row(done = done, at = if (done) 10.0 else null)), unit = unit)

    private fun workout(unit: String = "kg", vararg entries: Entry) =
        ActiveWorkout(id = "w1", name = "Push", unit = unit, restSec = 90.0, entries = entries.toList())

    private fun state(unit: String = "kg", vararg entries: Entry) = SessionState(workout = workout(unit, *entries))

    @Test fun aTickCarriesTheUnitItWasShownIn() {
        val kg = SessionCore.tick(state("kg", entry()), 0, 0, null, 60.0, 8.0, null, 1.0, "k").second!!
        assertEquals("kg", kg["unit"]!!.jsonPrimitive.content)
        val lb = SessionCore.tick(state("lb", entry()), 0, 0, null, 135.0, 8.0, null, 1.0, "l").second!!
        assertEquals("lb", lb["unit"]!!.jsonPrimitive.content)
        val own = SessionCore.tick(state("kg", entry(unit = "lb")), 0, 0, null, 135.0, 8.0, null, 1.0, "o").second!!
        assertEquals("the exercise's own unit, not the phone's profile unit", "lb", own["unit"]!!.jsonPrimitive.content)
    }

    @Test fun aTimedSetWithoutWeightInventsNoUnit() {
        val hold = Entry("p", "Plank", mode = "time", sets = listOf(SetRow(sec = 45.0)))
        val ev = SessionCore.tick(state("kg", hold), 0, 0, null, null, null, 45.0, 1.0, "h").second!!
        assertNull(ev["w"])
        assertNull(ev["unit"])
    }

    @Test fun aCorrectionCarriesTheUnitItIsShownIn() {
        val ev = SetFix.correct(state("kg", entry(unit = "lb", done = true)), 0, 0, null,
            SetFix.Numbers(140.0, 8.0), now = 20.0, id = "c").second!!
        assertEquals("lb", ev["unit"]!!.jsonPrimitive.content)
    }

    @Test fun aPendingTickIsConvertedWhenANewSnapshotChangesTheUnit() {
        var s = SessionCore.applySnapshot(SessionState(), Snapshot(unit = "kg", active = workout("kg", entry())))
        val (ticked, ev) = SessionCore.tick(s, 0, 0, null, 100.0, 5.0, null, 1.0, "t")
        assertEquals("kg", ev!!["unit"]!!.jsonPrimitive.content)
        // The phone switches to lb before it applies the tick: the watch still shows the same load.
        s = SessionCore.applySnapshot(ticked, Snapshot(unit = "lb", active = workout("lb", entry())))
        assertEquals(100 / 0.45359237, s.workout!!.entries[0].sets[0].w!!, 0.001)
        assertNotNull("the tick still waits for the phone", s.pending["n0:b#0"])
    }

    @Test fun aUnitlessTickSavedByAnOlderBuildKeepsItsNumber() {
        var s = SessionCore.applySnapshot(SessionState(), Snapshot(unit = "kg", active = workout("kg", entry())))
        s = SessionCore.tick(s, 0, 0, null, 100.0, 5.0, null, 1.0, "t").first
        val legacy = s.copy(pending = mapOf("n0:b#0" to PendingTick(70.0, 5.0, 1.0)))
        val lb = SessionCore.applySnapshot(legacy, Snapshot(unit = "lb", active = workout("lb", entry())))
        assertEquals("no unit is no provenance: no guessed conversion", 70.0, lb.workout!!.entries[0].sets[0].w!!, 0.0)
    }

    @Test fun aUnitChangeStartsTheDraftAgainInsteadOfRelabellingIt() {
        val kg = Drafts.key("w1", "b", 0, 0, null, unit = "kg")
        val turned = Drafts.next(Draft(), kg, 100.0, 8.0, 30.0).withWeight(110.0)
        assertEquals("the same set and unit keep the lifter's number", 110.0, Drafts.next(turned, kg, 100.0, 8.0, 30.0).w, 0.0)
        val lb = Drafts.key("w1", "b", 0, 0, null, unit = "lb")
        val fresh = Drafts.next(turned, lb, 220.0, 8.0, 30.0)
        assertEquals("the plan's number in the new unit, not 110 relabelled lb", 220.0, fresh.w, 0.0)
        assertFalse(fresh.touched)
    }

    @Test fun theUnitSurvivesThePersistedOutbox() {
        val ev = SessionCore.tick(state("lb", entry()), 0, 0, null, 135.0, 8.0, null, 1.0, "o").second!!
        val (box, _) = OutboxCore.add(Outbox(), ev)!!
        val back = WireJson.decodeFromString(Outbox.serializer(), WireJson.encodeToString(Outbox.serializer(), box))
        assertEquals("lb", WireJson.parseToJsonElement(back.items.first().json).jsonObject["unit"]!!.jsonPrimitive.content)
    }
}
