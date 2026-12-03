import XCTest
@testable import WatchCore

/// The transient ADP zero proof the wrist sends: a real load edit, never a default zero.
final class ZeroEvidenceTests: XCTestCase {
    func row(_ w: Double?, _ r: Double?, done: Bool = false, at: Double? = nil) -> SetRow {
        SetRow(w: w, r: r, sec: nil, done: done, warmup: false, at: at)
    }

    func entry(_ sets: [SetRow]) -> Entry {
        Entry(id: "adp", name: "Press", mode: "reps", restSec: nil, last: nil, sets: sets)
    }

    func state(_ entries: [Entry]) -> SessionState {
        let w = ActiveWorkout(id: "w1", name: "ADP", unit: "kg", cur: 0, restSec: 90, rest: nil, entries: entries)
        return SessionCore.applySnapshot(SessionState(), Snapshot(v: 1, unit: "kg", restSec: 90, active: w, ready: nil, settings: nil))
    }

    func testATickCarriesProofOnlyWithNumericZero() {
        let s = state([entry([row(20, 8), row(20, 8)])])
        let edited = SessionCore.tick(s, entry: 0, set: 0, w: 0, r: 8, at: 1, id: "z", zeroEntered: true).1
        XCTAssertEqual(edited?["zeroEntered"] as? Bool, true)
        let ordinary = SessionCore.tick(s, entry: 0, set: 0, w: 0, r: 8, at: 1, id: "n").1
        XCTAssertNil(ordinary?["zeroEntered"], "an ordinary zero carries no proof")
        let positive = SessionCore.tick(s, entry: 0, set: 0, w: 5, r: 8, at: 1, id: "p", zeroEntered: true).1
        XCTAssertNil(positive?["zeroEntered"], "a positive load is not a zero")
        let hold = SessionCore.tick(s, entry: 0, set: 0, w: nil, r: nil, sec: 30, at: 1, id: "h", zeroEntered: true).1
        XCTAssertNil(hold?["zeroEntered"], "a hold without weight is not a zero")
    }

    func testAPerSideTickKeepsTheProofOnItsSide() {
        var e = entry([row(20, 16)])
        e.perSide = true
        e.sets[0].sides = Sides(L: SideRow(w: 20, r: 8, done: false), R: SideRow(w: 20, r: 8, done: false))
        let s = state([e])
        let (next, ev) = SessionCore.tick(s, entry: 0, set: 0, side: "L", w: 0, r: 8, at: 5, id: "l", zeroEntered: true)
        XCTAssertEqual(ev?["side"] as? String, "L")
        XCTAssertEqual(ev?["zeroEntered"] as? Bool, true)
        XCTAssertEqual(next.workout?.entries[0].sets[0].sides?.L.w, 0)
        XCTAssertEqual(next.workout?.entries[0].sets[0].sides?.R.w, 20)
    }

    func testTheOutboxReplayKeepsTheProof() throws {
        let s = state([entry([row(20, 8)])])
        let event = try XCTUnwrap(SessionCore.tick(s, entry: 0, set: 0, w: 0, r: 8, at: 1, id: "z", zeroEntered: true).1)
        let (out, _) = try XCTUnwrap(OutboxCore.add(Outbox(), event))
        let back = try JSONDecoder().decode(Outbox.self, from: JSONEncoder().encode(out))
        let parsed = try XCTUnwrap((try? JSONSerialization.jsonObject(with: Data(back.items[0].json.utf8))) as? [String: Any])
        XCTAssertEqual(parsed["zeroEntered"] as? Bool, true)
    }

    func testOnlyARealEditMakesAZero() {
        XCTAssertTrue(SessionCore.weightZeroEntered(previous: 20, next: 0, explicit: false, kept: false))
        XCTAssertFalse(SessionCore.weightZeroEntered(previous: 0, next: 0, explicit: false, kept: false), "the plan's own zero is not proof")
        XCTAssertTrue(SessionCore.weightZeroEntered(previous: 0, next: 0, explicit: true, kept: false), "a typed zero is proof")
        XCTAssertTrue(SessionCore.weightZeroEntered(previous: 0, next: 0, explicit: false, kept: true), "the same verified zero is kept")
        XCTAssertFalse(SessionCore.weightZeroEntered(previous: 0, next: 5, explicit: true, kept: true), "a positive edit clears it")
    }

    func testCorrectingACompletedSetCarriesTheProof() {
        let s = state([entry([row(20, 8, done: true, at: 1)])])
        let (_, ev) = SetFix.correct(s, entry: 0, set: 0, side: nil, to: SetFix.Numbers(w: 0, r: 8, sec: nil),
                                     now: 2, id: "fix", zeroEntered: true)
        XCTAssertEqual(ev?["zeroEntered"] as? Bool, true)
    }
}
