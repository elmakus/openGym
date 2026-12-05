# openGym Personal — fork features and plans

A non-commercial fork of [DuarteSantos8/openGym](https://github.com/DuarteSantos8/openGym). This file describes differences and potential extensions, not the complete feature list of upstream openGym. See [README](README.md), [upstream roadmap](ROADMAP.md), [upstream changelog](CHANGELOG.md), and [license](LICENSE) / [media notices](NOTICE.md).

## Available

| Feature | Description |
| --- | --- |
| Hide suggested reps | Optional, independent controls for the workout screen, watches and widgets. Hide suggested working-set reps without changing the prescription or the actual logged result. Released in the 1.4.5-based Personal build; real-device coverage varies by surface. |
| Personal Android builds | A separately signed Android package and dedicated [release feed](https://github.com/elmakus/openGym/releases), starting with [personal-9](https://github.com/elmakus/openGym/releases/tag/personal-9); v1.4.6-based [personal-27](https://github.com/elmakus/openGym/releases/tag/personal-27) is released. |
| Target RIR | Optional prescribed RIR ranges per exercise slot, separate from actual effort logging. Released in [personal-22](https://github.com/elmakus/openGym/releases/tag/personal-22). |
| Compatible workouts | Share progression history only between compatible exercise prescriptions and contexts. Released in [personal-22](https://github.com/elmakus/openGym/releases/tag/personal-22). |
| Autoregulated Double Progression (ADP) | First-working-set-based load adjustment and next-session progression. Released in [personal-25](https://github.com/elmakus/openGym/releases/tag/personal-25) for Android; matching server images published. The matching Personal-25 server version was deployed; physical Garmin verification remains pending. |
| Estimated reps to failure | Extends Hide suggested reps: the first +/− tap on an eligible hidden reps field reveals an editable estimate for the current load, using comparable logged work sets, a fixed assumed two-rep reserve and the Nuzzo load–reps model. No new menu or setting, actual effort monitoring, or change to ADP. Released in [personal-27](https://github.com/elmakus/openGym/releases/tag/personal-27) for Android; matching server images published, coordinated rollout and physical Garmin verification pending. Inspired by [sphr2k's load forecast](https://github.com/sphr2k/openGym/blob/main/frontend/src/lib/progression.js#L579). |

## Planned

| Feature | Description |
| --- | --- |
| Strength trends grouped by exercise and muscle | Informational trends from comparable logged exercise performance, summarized by muscle group. Design specified: Nuzzo model with fixed assumed two-rep reserve, flexible monthly periods and All time; no actual effort monitoring or effect on workout prescriptions or progression. Inspired by [Go Hevier — D140–141](https://github.com/lodepav/openGym-Hevier/blob/hevier/main/hevier/FEATURES.md#home-navigation-and-look). |

## Ideas and research

Candidates only, not implementation commitments. Compare against the current upstream before approving any change.

No additional research candidates listed.

## Merged upstream

Move verified upstream-adopted fork features here when they no longer require a fork-only change. Link the upstream issue, PR or release when confirmed.

## Maintenance

Keep this inventory current when a feature is accepted, developed, released or adopted upstream. Verify status against source and release evidence. Distinguish research candidates from approved plans; adding a row does not authorize implementation or publication. Keep upstream documentation and attribution intact, and do not duplicate private implementation notes or personal data here.
