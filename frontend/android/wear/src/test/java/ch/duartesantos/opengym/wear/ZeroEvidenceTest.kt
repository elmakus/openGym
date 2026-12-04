package ch.duartesantos.opengym.wear

import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The transient ADP zero proof the wrist sends: a real load edit, never a default zero. */
class ZeroEvidenceTest {
    private fun started(vararg e: Entry) = SessionCore.applySnapshot(SessionState(),
        Snapshot(active = ActiveWorkout(id = "w1", name = "ADP", unit = "kg", entries = e.toList())))

    private fun proof(ev: Event?) = (ev?.get("zeroEntered") as? JsonPrimitive)?.boolean

    @Test fun aTickCarriesProofOnlyWithNumericZero() {
        val s = started(Entry("adp", "Press", sets = listOf(SetRow(w = 20.0, r = 8.0), SetRow(w = 20.0, r = 8.0))))
        val (_, edited) = SessionCore.tick(s, 0, 0, null, 0.0, 8.0, null, 1.0, "z", zeroEntered = true)
        assertTrue(proof(edited)!!)
        assertNull("an ordinary zero carries no proof", proof(SessionCore.tick(s, 0, 0, null, 0.0, 8.0, null, 1.0, "n").second))
        assertNull("a positive load is not a zero", proof(SessionCore.tick(s, 0, 0, null, 5.0, 8.0, null, 1.0, "p", zeroEntered = true).second))
        assertNull("a hold without weight is not a zero", proof(SessionCore.tick(s, 0, 0, null, null, null, 30.0, 1.0, "h", zeroEntered = true).second))
    }

    @Test fun aCapturedZeroOnTheExactOpenRowKeepsItsSid() {
        val s = started(Entry("press", "Press", adp = true, sets = listOf(
            SetRow(w = 0.0, r = 8.0, sid = "set-1", zeroIntent = true))))
        val (_, ev) = SessionCore.tick(s, 0, 0, null, 0.0, 8.0, null, 1.0, "z")
        assertEquals("set-1", (ev!!["sid"] as JsonPrimitive).content)
        assertTrue(proof(ev)!!)
        val out = OutboxCore.add(Outbox(), ev)!!.first
        val back = WireJson.decodeFromString(Outbox.serializer(), WireJson.encodeToString(Outbox.serializer(), out))
        assertTrue((WireJson.parseToJsonElement(back.items.single().json).jsonObject["zeroEntered"] as JsonPrimitive).boolean)
    }

    @Test fun capturedZeroNeedsAdpTheOpenRowAndAnExactSid() {
        fun event(e: Entry, w: Double = 0.0, side: String? = null, rowDone: Boolean = false) = SessionCore.tick(
            started(e.copy(sets = e.sets.map { it.copy(done = rowDone) })), 0, 0, side, w, 8.0, null, 1.0, "z").second
        val exact = Entry("press", "Press", adp = true, sets = listOf(SetRow(w = 0.0, r = 8.0, sid = "s", zeroIntent = true)))
        assertTrue(proof(event(exact))!!)
        assertNull("no captured ADP mode", proof(event(exact.copy(adp = null))))
        assertNull("not the planned mode", proof(event(exact.copy(adp = false))))
        assertNull("no stable row id", proof(event(exact.copy(sets = listOf(SetRow(w = 0.0, r = 8.0, zeroIntent = true))))))
        assertNull("a done row is not open", proof(event(exact, rowDone = true)))
        assertNull("another row's intent", proof(event(exact.copy(sets = listOf(
            SetRow(w = 0.0, r = 8.0, sid = "s"), SetRow(w = 0.0, r = 8.0, sid = "t", zeroIntent = true))))))
        assertNull("a positive load is not a zero", proof(event(exact, w = 5.0)))
        assertNull("an exact row cannot claim a side", proof(event(exact.copy(sets = listOf(exact.sets[0].copy(
            sides = Sides(L = SideRow(0.0, 8.0), R = SideRow(0.0, 8.0))))), side = "L")))
    }

    @Test fun aPerSideCapturedZeroBelongsToItsOwnOpenSideOnly() {
        fun set(l: Boolean?, r: Boolean?) = Entry("split", "Split squat", perSide = true, adp = true, sets = listOf(
            SetRow(w = 0.0, r = 8.0, sid = "pair", sides = Sides(
                L = SideRow(0.0, 8.0, zeroIntent = l), R = SideRow(0.0, 8.0, zeroIntent = r)))))
        val left = SessionCore.tick(started(set(true, null)), 0, 0, "L", 0.0, 8.0, null, 1.0, "l").second
        assertTrue(proof(left)!!)
        assertEquals("pair", (left!!["sid"] as JsonPrimitive).content)
        assertNull("the right side did not capture a zero", proof(SessionCore.tick(started(set(true, null)), 0, 0, "R", 0.0, 8.0, null, 1.0, "r").second))
        assertNull("a done side is not open", proof(SessionCore.tick(started(set(true, null).copy(sets = listOf(
            set(true, null).sets[0].copy(sides = Sides(L = SideRow(0.0, 8.0, done = true, zeroIntent = true), R = SideRow()))))), 0, 0, "L", 0.0, 8.0, null, 1.0, "l").second))
    }

    @Test fun aPerSideTickKeepsTheProofOnItsSide() {
        val s = started(Entry("split", "Split squat", perSide = true, sets = listOf(SetRow(w = 20.0, r = 16.0,
            sides = Sides(L = SideRow(20.0, 8.0), R = SideRow(20.0, 8.0))))))
        val (next, ev) = SessionCore.tick(s, 0, 0, "L", 0.0, 8.0, null, 5.0, "l", zeroEntered = true)
        assertEquals("L", (ev!!["side"] as JsonPrimitive).content)
        assertTrue(proof(ev)!!)
        assertEquals(0.0, next.workout!!.entries[0].sets[0].sides!!.L.w!!, 0.0)
        assertEquals(20.0, next.workout!!.entries[0].sets[0].sides!!.R.w!!, 0.0)
    }

    @Test fun theOutboxReplayKeepsTheProof() {
        val s = started(Entry("adp", "Press", sets = listOf(SetRow(w = 20.0, r = 8.0))))
        val event = SessionCore.tick(s, 0, 0, null, 0.0, 8.0, null, 1.0, "z", zeroEntered = true).second!!
        val out = OutboxCore.add(Outbox(), event)!!.first
        val back = WireJson.decodeFromString(Outbox.serializer(), WireJson.encodeToString(Outbox.serializer(), out))
        assertTrue((WireJson.parseToJsonElement(back.items.single().json).jsonObject["zeroEntered"] as JsonPrimitive).boolean)
    }

    @Test fun onlyARealEditMakesAZero() {
        assertTrue(weightZeroEntered(20.0, 0.0, explicit = false, kept = false))
        assertFalse("the plan's own zero is not proof", weightZeroEntered(0.0, 0.0, explicit = false, kept = false))
        assertTrue("a typed zero is proof", weightZeroEntered(0.0, 0.0, explicit = true, kept = false))
        assertTrue("the same verified zero is kept", weightZeroEntered(0.0, 0.0, explicit = false, kept = true))
        assertFalse("a positive edit clears it", weightZeroEntered(0.0, 5.0, explicit = true, kept = true))

        assertTrue(Draft(w = 20.0).withWeight(0.0).zeroEntered)
        assertFalse(Draft(w = 0.0).withWeight(0.0).zeroEntered)
        assertTrue(Draft(w = 0.0).withWeight(0.0, explicit = true).zeroEntered)
        assertTrue(Draft(w = 0.0, zeroEntered = true).withWeight(0.0).zeroEntered)
        assertFalse(Draft(w = 0.0, zeroEntered = true).withWeight(5.0).zeroEntered)
    }

    @Test fun aFreshDraftOrFixStartsWithNoProof() {
        val key = Drafts.key("w", "adp", 0, 0, null)
        val plan = SetFix.Numbers(0.0, 8.0, 30.0)
        val kept = Draft(key = key, w = 0.0, r = 8.0, sec = 30.0, from = plan, zeroEntered = true)
        assertEquals(kept, Drafts.next(kept, key, 0.0, 8.0, 30.0))
        assertEquals(kept, Drafts.next(kept, key, 5.0, 8.0, 30.0))
        assertFalse(Drafts.next(kept, Drafts.key("w", "adp", 0, 0, null, "replacement"), 0.0, 8.0, 30.0).zeroEntered)
        assertFalse(Drafts.next(kept, Drafts.key("w", "adp", 0, 1, null), 0.0, 8.0, 30.0).zeroEntered)
        assertFalse(Drafts.next(kept, key, 0.0, 8.0, 30.0, force = true).zeroEntered)

        val fix = Fix(SetRef(0, 0), null, 20.0, 8.0, 0.0, SetFix.Numbers(20.0, 8.0, null))
        assertTrue(fix.withWeight(0.0).zeroEntered)
        assertFalse(fix.withWeight(5.0).zeroEntered)
        val zeroFix = Fix(SetRef(0, 0), null, 0.0, 8.0, 0.0, SetFix.Numbers(0.0, 8.0, null))
        assertTrue(zeroFix.withWeight(0.0, explicit = true).changed)
    }

    @Test fun correctingACompletedSetCarriesTheProof() {
        val s = started(Entry("adp", "Press", sets = listOf(SetRow(w = 20.0, r = 8.0, done = true, at = 1.0))))
        val (_, ev) = SetFix.correct(s, 0, 0, null, SetFix.Numbers(0.0, 8.0, null), now = 2.0, id = "fix", zeroEntered = true)
        assertTrue(proof(ev)!!)
    }
}
