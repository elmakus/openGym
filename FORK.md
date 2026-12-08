# openGym Personal — fork features and plans

A non-commercial fork of [DuarteSantos8/openGym](https://github.com/DuarteSantos8/openGym). This file describes differences and potential extensions, not the complete feature list of upstream openGym. See [README](README.md), [upstream roadmap](ROADMAP.md), [upstream changelog](CHANGELOG.md), and [license](LICENSE) / [media notices](NOTICE.md).

## Available in Personal 31

[Personal 31](https://github.com/elmakus/openGym/releases/tag/personal-31) is a signed Android release based on upstream v1.4.6, with matching server images published from commit `4d8ad0da`. The final technical review and [Tests run 47739119018](https://github.com/elmakus/openGym/actions/runs/47739119018) passed. The separate Personal package (`ch.duartesantos.opengym.personal`) retains its signing identity and uses versionCode 31. Native Garmin Vivoactive 6 runtime verification remains deferred; static checks and protocol-model tests are not device verification. Install the matching phone and server versions together after making a backup.

| Feature | Current behavior |
| --- | --- |
| ADP and Compatible workouts | Use the first actual ordinary working set, compatible prescription range/policy and planned context, legal current equipment steps, and a 4% correction per rep outside the range (raw correction capped at 20%). Reaching the maximum exactly increases the next session only. Preserve manually entered and completed facts, including zero versus missing values and independent sides. For equal intended and actual side loads, use the weaker side after both sides are completed. |
| Estimated reps to failure | The first adjustment of a hidden eligible reps field reveals an editable estimate. Use two or three comparable prior sessions within 42 days, across routines and gyms, with the fixed assumed two-rep reserve; preserve ordinary fallback when comparable evidence is insufficient. No actual effort monitoring or new setting. |
| Strength trends | Informational exercise and muscle-group trends from comparable logged performance, using the Nuzzo model with a fixed assumed two-rep reserve, flexible monthly periods and All time. They do not alter prescriptions or progression. Inspired by [Go Hevier — D140–141](https://github.com/lodepav/openGym-Hevier/blob/hevier/main/hevier/FEATURES.md#home-navigation-and-look). |
| Hide suggested reps and deload | One profile setting across the supported phone, Android widget/notification and Garmin logging surfaces. Actual native deload entries show prescribed reps and are excluded from ADP and forecasts without changing the preference. Native deload controls remain available. |
| Lock workout structure | Planned live workouts start locked. Deliberate per-session unlock/relock permits manual structural changes. Actual logging, Undo, timers and automatic progression remain available. Ordinary history editing and native freestyle/backfill behavior are retained. |
| Simplified scope | Remove the fork's separate Target RIR/progression variants and unsupported-platform extensions, while preserving native effort logging, native applications and factual history. Current matched client/API, safe forward upgrades and coordinated rollback remain supported. No dedicated old-client or downgrade adapter and no rewrite of historical workouts. |

The supported personal scope is Android, Garmin Vivoactive 6, web and the matching server. The historical inventory below describes earlier releases, not additional controls in Personal 31.

## Earlier releases

| Feature | Description |
| --- | --- |
| Hide suggested reps | Optional, independent controls for the workout screen, watches and widgets. Hide suggested working-set reps without changing the prescription or the actual logged result. Released in the 1.4.5-based Personal build; real-device coverage varies by surface. |
| Personal Android builds | A separately signed Android package and dedicated [release feed](https://github.com/elmakus/openGym/releases), starting with [personal-9](https://github.com/elmakus/openGym/releases/tag/personal-9); v1.4.6-based [personal-27](https://github.com/elmakus/openGym/releases/tag/personal-27) is released. |
| Target RIR | Optional prescribed RIR ranges per exercise slot, separate from actual effort logging. Released in [personal-22](https://github.com/elmakus/openGym/releases/tag/personal-22). |
| Compatible workouts | Share progression history only between compatible exercise prescriptions and contexts. Released in [personal-22](https://github.com/elmakus/openGym/releases/tag/personal-22). |
| Autoregulated Double Progression (ADP) | First-working-set-based load adjustment and next-session progression. Released in [personal-25](https://github.com/elmakus/openGym/releases/tag/personal-25) for Android; matching server images published. The matching Personal-25 server version was deployed; physical Garmin verification remains pending. |
| Estimated reps to failure | Extends Hide suggested reps: the first +/− tap on an eligible hidden reps field reveals an editable estimate for the current load, using comparable logged work sets, a fixed assumed two-rep reserve and the Nuzzo load–reps model. No new menu or setting, actual effort monitoring, or change to ADP. Released in [personal-27](https://github.com/elmakus/openGym/releases/tag/personal-27) for Android; matching server images published, coordinated rollout and physical Garmin verification pending. Inspired by [sphr2k's load forecast](https://github.com/sphr2k/openGym/blob/main/frontend/src/lib/progression.js#L579). |

## Planned

The following approved changes are implemented in a local candidate and are undergoing final verification. They are not part of the released Personal 31 build.

| Feature | Pending update |
| --- | --- |
| ADP and Compatible workouts | With no compatible prescription or explicit positive planned load, estimate an opening load from comparable first-set history and the middle of the prescribed rep range. If unavailable, use a legal, non-harder factual starting load or manual entry. Confirm harder actual loads demonstrated in ordinary later sets at or above the range minimum. Preserve completed facts, assisted zero-help progression and consistent Finish/Start recommendations. |
| Estimated reps (Forecast) | Reveal the estimated repetition count with the assumed two-rep reserve, rather than estimated capacity to failure. The existing historical capacity model and Strength trends calculation remain unchanged. |
| Android workout logging and exercise technique | Retain actual completed side facts in Finish, and show optional expandable technique instructions below workout media in Cards. Include updated Polish instructions for selected exercises. |

## Ideas and research

Candidates only, not implementation commitments. Compare against the current upstream before approving any change.

No additional research candidates listed.

## Merged upstream

Move verified upstream-adopted fork features here when they no longer require a fork-only change. Link the upstream issue, PR or release when confirmed.

## Maintenance

Keep this inventory current when a feature is accepted, developed, released or adopted upstream. Verify status against source and release evidence. Distinguish research candidates from approved plans; adding a row does not authorize implementation or publication. Keep upstream documentation and attribution intact, and do not duplicate private implementation notes or personal data here.
