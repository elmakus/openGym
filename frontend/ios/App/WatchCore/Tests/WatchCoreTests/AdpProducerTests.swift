import XCTest
@testable import WatchCore

/// The iOS/Watch producer side of the ADP offline contract (frontend lib/watch-sync.js, lead's
/// `adp: true` / `zeroIntent`, and the ready/start `adpTargetRirEnabled` capture).
final class AdpProducerTests: XCTestCase {
    func row(_ w: Double?, _ r: Double?, done: Bool = false, sid: String? = nil) -> SetRow {
        var row = SetRow(w: w, r: r, sec: nil, done: done, warmup: false, at: nil)
        row.sid = sid
        return row
    }

    func entry(_ sets: [SetRow], adp: Bool = true) -> Entry {
        var e = Entry(id: "0017", name: "Press", mode: "reps", restSec: nil, last: nil, sets: sets)
        e.adp = adp
        return e
    }

    func state(_ entries: [Entry]) -> SessionState {
        let w = ActiveWorkout(id: "w1", name: "ADP", unit: "kg", cur: 0, restSec: 90, rest: nil, entries: entries)
        return SessionCore.applySnapshot(SessionState(), Snapshot(v: 1, unit: "kg", restSec: 90, active: w, ready: nil, settings: nil))
    }

    func testReadyTargetRirModeReadsTrueFalseAndAbsentExactly() throws {
        let enabled = try JSONDecoder().decode(ReadySession.self, from: Data(#"{"routineIds":[],"name":"A","entries":[],"adpTargetRirEnabled":true}"#.utf8))
        XCTAssertEqual(enabled.adpTargetRirEnabled, true)
        let simplified = try JSONDecoder().decode(ReadySession.self, from: Data(#"{"routineIds":[],"name":"A","entries":[],"adpTargetRirEnabled":false}"#.utf8))
        XCTAssertEqual(simplified.adpTargetRirEnabled, false)
        let legacy = try JSONDecoder().decode(ReadySession.self, from: Data(#"{"routineIds":[],"name":"A","entries":[]}"#.utf8))
        XCTAssertNil(legacy.adpTargetRirEnabled)
    }

    func testStartCarriesTheCapturedModeWithoutTurningFalseIntoAbsent() throws {
        for captured in [true, false] {
            let ready = ReadySession(routineIds: ["r"], name: "Push", entries: [], adpTargetRirEnabled: captured)
            let (_, event) = SessionCore.start(SessionState(), ready, wid: "watch-1", at: 5, id: "s")
            XCTAssertEqual(event["adpTargetRirEnabled"] as? Bool, captured)
        }
        let ready = ReadySession(routineIds: ["r"], name: "Push", entries: [])
        let (_, event) = SessionCore.start(SessionState(), ready, wid: "watch-2", at: 5, id: "s2")
        XCTAssertNil(event["adpTargetRirEnabled"])
    }

    func testAFalseCaptureSurvivesTheOutboxReplay() throws {
        let ready = ReadySession(routineIds: ["r"], name: "Push", entries: [], adpTargetRirEnabled: false)
        let (_, event) = SessionCore.start(SessionState(), ready, wid: "watch-1", at: 5, id: "s")
        let (out, _) = try XCTUnwrap(OutboxCore.add(Outbox(), event))
        let back = try JSONDecoder().decode(Outbox.self, from: JSONEncoder().encode(out))
        let parsed = try XCTUnwrap((try? JSONSerialization.jsonObject(with: Data(back.items[0].json.utf8))) as? [String: Any])
        XCTAssertEqual(parsed["adpTargetRirEnabled"] as? Bool, false)
    }

    func testDisplayedZeroIntentIsExactToTheRowOrSide() throws {
        let json = #"{"v":1,"active":{"id":"w","name":"A","unit":"kg","cur":0,"restSec":90,"entries":[{"id":"0017","name":"Press","mode":"reps","adp":true,"sets":[{"w":0,"r":8,"done":false,"warmup":false,"sid":"a","zeroIntent":true},{"w":0,"r":8,"done":false,"warmup":false,"sid":"b"},{"w":0.00001,"r":8,"done":false,"warmup":false,"sid":"c","zeroIntent":true},{"w":0,"r":8,"done":false,"warmup":false,"sid":"p","sides":{"L":{"w":0,"r":4,"done":false,"zeroIntent":true},"R":{"w":0,"r":4,"done":false}}},{"w":0,"r":8,"done":false,"warmup":false,"sid":"q","sides":{"L":{"w":0,"r":4,"done":true,"zeroIntent":true},"R":{"w":0,"r":4,"done":false}}}]}]}}"#
        let snap = try JSONDecoder().decode(Snapshot.self, from: Data(json.utf8))
        let s = SessionCore.applySnapshot(SessionState(), snap)
        let e = try XCTUnwrap(s.workout?.entries[0])
        XCTAssertEqual(e.adp, true)
        XCTAssertEqual(e.sets[0].zeroIntent, true)
        XCTAssertTrue(SessionCore.displayedZeroIntent(s, entry: 0, set: 0, side: nil, w: 0))
        XCTAssertFalse(SessionCore.displayedZeroIntent(s, entry: 0, set: 0, side: nil, w: 0.00001))
        XCTAssertFalse(SessionCore.displayedZeroIntent(s, entry: 0, set: 1, side: nil, w: 0), "no captured intent")
        XCTAssertFalse(SessionCore.displayedZeroIntent(s, entry: 0, set: 2, side: nil, w: 0.00001), "not an exact zero")
        XCTAssertTrue(SessionCore.displayedZeroIntent(s, entry: 0, set: 3, side: "L", w: 0))
        XCTAssertFalse(SessionCore.displayedZeroIntent(s, entry: 0, set: 3, side: "R", w: 0), "not the other limb")
        XCTAssertFalse(SessionCore.displayedZeroIntent(s, entry: 0, set: 3, side: nil, w: 0), "no row-level intent on a pair")
        XCTAssertFalse(SessionCore.displayedZeroIntent(s, entry: 0, set: 4, side: "L", w: 0), "that limb is already done")
    }

    func testNonAdpOrNonNumericZeroCarriesNoProof() throws {
        var e = entry([row(0, 8, sid: "a")], adp: false)
        e.sets[0].zeroIntent = true
        var s = state([e])
        XCTAssertFalse(SessionCore.displayedZeroIntent(s, entry: 0, set: 0, side: nil, w: 0), "not an ADP entry")
        var adp = try XCTUnwrap(s.workout?.entries[0])
        adp.adp = true
        adp.sets[0].done = true
        s.workout = ActiveWorkout(id: "w1", name: "ADP", unit: "kg", cur: 0, restSec: 90, rest: nil, entries: [adp])
        XCTAssertFalse(SessionCore.displayedZeroIntent(s, entry: 0, set: 0, side: nil, w: 0), "a done row is not open")
        adp.sets[0].done = false
        s.workout = ActiveWorkout(id: "w1", name: "ADP", unit: "kg", cur: 0, restSec: 90, rest: nil, entries: [adp])
        XCTAssertFalse(SessionCore.displayedZeroIntent(s, entry: 0, set: 0, side: nil, w: 5))
        XCTAssertFalse(SessionCore.displayedZeroIntent(s, entry: 0, set: 0, side: nil, w: nil))
        XCTAssertTrue(SessionCore.displayedZeroIntent(s, entry: 0, set: 0, side: nil, w: 0))
    }

    func testAZeroIntentTickCarriesTheStableSidAndUnit() throws {
        var e = entry([row(0, 8, sid: "a"), row(0, 8, sid: "b")])
        e.unit = "lb"
        let s = state([e])
        XCTAssertTrue(SessionCore.displayedZeroIntent(s, entry: 0, set: 0, side: nil, w: 0))
        let (_, ev) = SessionCore.tick(s, entry: 0, set: 0, w: 0, r: 8, at: 1, id: "t")
        let event = try XCTUnwrap(ev)
        XCTAssertEqual(event["zeroEntered"] as? Bool, true)
        XCTAssertEqual(event["w"] as? Double, 0)
        XCTAssertEqual(event["sid"] as? String, "a")
        XCTAssertEqual(event["unit"] as? String, "lb")
        let (_, ev2) = SessionCore.tick(s, entry: 0, set: 1, w: 0, r: 8, at: 2, id: "t2")
        XCTAssertNil(ev2?["zeroEntered"], "a row without captured intent stays an ordinary zero")
    }
}
