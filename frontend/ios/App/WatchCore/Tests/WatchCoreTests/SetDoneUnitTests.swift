import XCTest
@testable import WatchCore

/// A setDone keeps the unit its weight was shown in, not whatever unit the phone uses when it reads it.
final class SetDoneUnitTests: XCTestCase {
    func row(_ w: Double = 60, _ r: Double = 8, done: Bool = false, at: Double? = nil) -> SetRow {
        SetRow(w: w, r: r, sec: nil, done: done, warmup: false, at: at)
    }

    func entry(_ id: String = "b", unit: String? = nil, done: Bool = false) -> Entry {
        Entry(id: id, name: "Bench", mode: "reps", restSec: nil, last: nil,
              sets: [row(done: done, at: done ? 10 : nil)], unit: unit)
    }

    func workout(_ unit: String = "kg", _ entries: [Entry]) -> ActiveWorkout {
        ActiveWorkout(id: "w1", name: "Push", unit: unit, cur: 0, restSec: 90, rest: nil, entries: entries)
    }

    func snap(_ w: ActiveWorkout, unit: String = "kg") -> Snapshot {
        Snapshot(v: 1, unit: unit, restSec: 90, active: w, ready: nil, settings: nil)
    }

    func state(_ unit: String = "kg", _ e: Entry) -> SessionState {
        var s = SessionState()
        s.workout = workout(unit, [e])
        return s
    }

    func testATickCarriesTheUnitItWasShownIn() throws {
        let kg = try XCTUnwrap(SessionCore.tick(state("kg", entry()), entry: 0, set: 0, w: 60, r: 8, at: 1, id: "k").1)
        XCTAssertEqual(kg["unit"] as? String, "kg")
        let lb = try XCTUnwrap(SessionCore.tick(state("lb", entry()), entry: 0, set: 0, w: 135, r: 8, at: 1, id: "l").1)
        XCTAssertEqual(lb["unit"] as? String, "lb")
        let own = try XCTUnwrap(SessionCore.tick(state("kg", entry(unit: "lb")), entry: 0, set: 0, w: 135, r: 8, at: 1, id: "o").1)
        XCTAssertEqual(own["unit"] as? String, "lb", "the exercise's own unit, not the phone's profile unit")
    }

    func testATimedSetWithoutWeightInventsNoUnit() throws {
        let hold = Entry(id: "p", name: "Plank", mode: "time", restSec: nil, last: nil,
                         sets: [SetRow(w: nil, r: nil, sec: 45, done: false, warmup: false, at: nil)])
        let ev = try XCTUnwrap(SessionCore.tick(state("kg", hold), entry: 0, set: 0, w: nil, r: nil, sec: 45, at: 1, id: "h").1)
        XCTAssertNil(ev["w"])
        XCTAssertNil(ev["unit"])
    }

    func testACorrectionCarriesTheUnitItIsShownIn() throws {
        let ev = try XCTUnwrap(SetFix.correct(state("kg", entry(unit: "lb", done: true)), entry: 0, set: 0, side: nil,
                                              to: .init(w: 140, r: 8, sec: nil), now: 20, id: "c").1)
        XCTAssertEqual(ev["unit"] as? String, "lb")
    }

    func testAPendingTickIsConvertedWhenANewSnapshotChangesTheUnit() throws {
        var s = SessionCore.applySnapshot(SessionState(), snap(workout("kg", [entry()])))
        let (ticked, ev) = SessionCore.tick(s, entry: 0, set: 0, w: 100, r: 5, at: 1, id: "t")
        XCTAssertEqual(ev?["unit"] as? String, "kg")
        // Saved and restored with the session, then the phone switches to lb before it applies the tick.
        s = try JSONDecoder().decode(SessionState.self, from: JSONEncoder().encode(ticked))
        let lb = SessionCore.applySnapshot(s, snap(workout("lb", [entry()]), unit: "lb"))
        XCTAssertEqual(try XCTUnwrap(lb.workout?.entries[0].sets[0].w), 100 / 0.45359237, accuracy: 0.001)
        XCTAssertNotNil(lb.pending["e0:b#0"], "the tick still waits for the phone")
    }

    func testAUnitlessTickSavedByAnOlderBuildKeepsItsNumber() throws {
        var s = SessionCore.applySnapshot(SessionState(), snap(workout("kg", [entry()])))
        let (ticked, _) = SessionCore.tick(s, entry: 0, set: 0, w: 100, r: 5, at: 1, id: "t")
        s = ticked
        s.pending = ["e0:b#0": PendingTick(w: 70, r: 5, at: 1)]
        let lb = SessionCore.applySnapshot(s, snap(workout("lb", [entry()]), unit: "lb"))
        XCTAssertEqual(try XCTUnwrap(lb.workout?.entries[0].sets[0].w), 70.0, "no unit is no provenance: no guessed conversion")
    }

    func testARepOnlyCorrectionDoesNotLabelALegacyUnitlessPendingLoad() throws {
        var s = SessionCore.applySnapshot(SessionState(), snap(workout("kg", [entry()])))
        s.pending = ["e0:b#0": PendingTick(w: 70, r: 5, at: 1)]
        let lb = SessionCore.applySnapshot(s, snap(workout("lb", [entry()]), unit: "lb"))
        XCTAssertEqual(try XCTUnwrap(lb.workout?.entries[0].sets[0].w), 70.0, "no unit is no provenance: no guessed conversion")
        let (next, ev) = SetFix.correct(lb, entry: 0, set: 0, side: nil,
                                        to: .init(w: 70, r: 6, sec: nil), now: 20, id: "c")
        XCTAssertNil(ev?["w"], "a rep-only correction sends no load it cannot label")
        XCTAssertNil(ev?["unit"])
        XCTAssertEqual(try XCTUnwrap(ev?["r"] as? Double), 6.0)
        XCTAssertEqual(try XCTUnwrap(next.workout?.entries[0].sets[0].w), 70.0)
        XCTAssertEqual(try XCTUnwrap(next.pending["e0:b#0"]?.w), 70.0)
        XCTAssertEqual(try XCTUnwrap(next.pending["e0:b#0"]?.r), 6.0)
        XCTAssertEqual(try XCTUnwrap(next.pending["e0:b#0"]?.at), 20.0)
        XCTAssertNil(next.pending["e0:b#0"]?.unit)
        // The same snapshot, with no unit change, cannot label it either.
        var same = SessionCore.applySnapshot(SessionState(), snap(workout("kg", [entry()])))
        same.pending = ["e0:b#0": PendingTick(w: 70, r: 5, at: 1)]
        same = SessionCore.applySnapshot(same, snap(workout("kg", [entry()])))
        let (_, sameEv) = SetFix.correct(same, entry: 0, set: 0, side: nil,
                                         to: .init(w: 70, r: 6, sec: nil), now: 20, id: "s")
        XCTAssertNil(sameEv?["w"])
        XCTAssertNil(sameEv?["unit"])
        // A weight the lifter really changes is a new entry, in the unit on screen.
        let (changed, typed) = SetFix.correct(next, entry: 0, set: 0, side: nil,
                                              to: .init(w: 75, r: 6, sec: nil), now: 30, id: "d")
        XCTAssertEqual(try XCTUnwrap(typed?["w"] as? Double), 75.0)
        XCTAssertEqual(try XCTUnwrap(typed?["unit"] as? String), "lb")
        XCTAssertEqual(try XCTUnwrap(changed.workout?.entries[0].sets[0].w), 75.0)
        XCTAssertEqual(try XCTUnwrap(changed.pending["e0:b#0"]?.unit), "lb")
    }

    func testARepOnlyCorrectionDoesNotLabelALegacyUnitlessZeroLoad() throws {
        var s = SessionCore.applySnapshot(SessionState(), snap(workout("kg", [entry()])))
        s.pending = ["e0:b#0": PendingTick(w: 0, r: 5, at: 1)]
        let lb = SessionCore.applySnapshot(s, snap(workout("lb", [entry()]), unit: "lb"))
        XCTAssertEqual(try XCTUnwrap(lb.workout?.entries[0].sets[0].w), 0.0, "no unit is no provenance: no guessed conversion")
        let (next, ev) = SetFix.correct(lb, entry: 0, set: 0, side: nil,
                                        to: .init(w: 0, r: 6, sec: nil), now: 20, id: "c")
        XCTAssertNil(ev?["w"], "a rep-only correction sends no load it cannot label")
        XCTAssertNil(ev?["unit"])
        XCTAssertEqual(try XCTUnwrap(ev?["r"] as? Double), 6.0)
        XCTAssertEqual(try XCTUnwrap(next.workout?.entries[0].sets[0].w), 0.0)
        XCTAssertEqual(try XCTUnwrap(next.pending["e0:b#0"]?.w), 0.0)
        XCTAssertEqual(try XCTUnwrap(next.pending["e0:b#0"]?.r), 6.0)
        XCTAssertEqual(try XCTUnwrap(next.pending["e0:b#0"]?.at), 20.0)
        XCTAssertNil(next.pending["e0:b#0"]?.unit)
        XCTAssertNil(ev?["zeroEntered"])
    }

    func testARepOnlyCorrectionKeepsTheUnitOfAKnownPendingLoad() throws {
        var s = SessionCore.applySnapshot(SessionState(), snap(workout("kg", [entry()])))
        s = SessionCore.tick(s, entry: 0, set: 0, w: 100, r: 5, at: 1, id: "t").0
        s = SessionCore.applySnapshot(s, snap(workout("lb", [entry()]), unit: "lb"))
        let shown = 100 / 0.45359237
        XCTAssertEqual(try XCTUnwrap(s.workout?.entries[0].sets[0].w), shown, accuracy: 0.001)
        let (_, ev) = SetFix.correct(s, entry: 0, set: 0, side: nil,
                                     to: .init(w: shown, r: 6, sec: nil), now: 20, id: "c")
        XCTAssertEqual(try XCTUnwrap(ev?["w"] as? Double), shown, accuracy: 0.001)
        XCTAssertEqual(try XCTUnwrap(ev?["unit"] as? String), "lb")
    }

    func testTheUnitSurvivesThePersistedOutbox() throws {
        let ev = try XCTUnwrap(SessionCore.tick(state("lb", entry()), entry: 0, set: 0, w: 135, r: 8, at: 1, id: "o").1)
        let (box, _) = try XCTUnwrap(OutboxCore.add(Outbox(), ev))
        let back = try JSONDecoder().decode(Outbox.self, from: JSONEncoder().encode(box))
        let first = try XCTUnwrap(back.items.first)
        let saved = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(first.json.utf8)) as? [String: Any])
        XCTAssertEqual(saved["unit"] as? String, "lb")
    }
}
