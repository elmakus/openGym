# openGym Personal — fork features and plans

A non-commercial fork of [DuarteSantos8/openGym](https://github.com/DuarteSantos8/openGym). This file describes differences and potential extensions, not the complete feature list of upstream openGym. See [README](README.md), [upstream roadmap](ROADMAP.md), [upstream changelog](CHANGELOG.md), and [license](LICENSE) / [media notices](NOTICE.md).

## Available

| Feature | Description |
| --- | --- |
| Hide suggested reps | Optional, independent controls for the workout screen, watches and widgets. Hide suggested working-set reps without changing the prescription or the actual logged result. Released in the 1.4.5-based Personal build; real-device coverage varies by surface. |
| Personal Android builds | A separately signed Android package and dedicated [release feed](https://github.com/elmakus/openGym/releases), starting with [personal-9](https://github.com/elmakus/openGym/releases/tag/personal-9). |

## In development

These features are not yet released in this fork.

| Feature | Description |
| --- | --- |
| Target RIR | Optional prescribed RIR ranges per exercise slot, separate from actual effort logging. |
| Compatible workouts | Share progression history only between compatible exercise prescriptions and contexts. |
| Autoregulated Double Progression (ADP) | First-working-set-based load adjustment and next-session progression. |

## Planned

| Feature | Description |
| --- | --- |
| Estimated reps to failure | On-demand, informational estimate of maximum reps at the selected weight (RIR 0), accessible from the exercise menu. Hidden by default; never changes the workout, effort ratings, rep hints or progression. Research the prediction model and reuse native estimators where appropriate. Inspired by [sphr2k's load forecast](https://github.com/sphr2k/openGym/blob/main/frontend/src/lib/progression.js#L579). |

## Ideas and research

Candidates only, not implementation commitments. Compare against the current upstream before approving any change.

| Idea | Reference |
| --- | --- |
| Preview the next workout's working sets and optionally override them for that session only | [Go Hevier — Routines, D128](https://github.com/lodepav/openGym-Hevier/blob/hevier/main/hevier/FEATURES.md#routines) |
| Suggest exercise substitutions from previous swaps and the current gym's history | [Go Hevier — Workout, D129](https://github.com/lodepav/openGym-Hevier/blob/hevier/main/hevier/FEATURES.md#workout) |
| Strength trends grouped by exercise and muscle | [Go Hevier — D140–141](https://github.com/lodepav/openGym-Hevier/blob/hevier/main/hevier/FEATURES.md#home-navigation-and-look) |
| Compare machine-brand histories side by side and track cable ratios | [Go Hevier — D96, D43](https://github.com/lodepav/openGym-Hevier/blob/hevier/main/hevier/FEATURES.md#gyms-machines-and-labels) |
| Move already logged sets to the correct exercise | [faekz0r/openGym](https://github.com/faekz0r/openGym/commit/49ecf487) |

## Merged upstream

Move verified upstream-adopted fork features here when they no longer require a fork-only change. Link the upstream issue, PR or release when confirmed.

## Maintenance

Keep this inventory current when a feature is accepted, developed, released or adopted upstream. Verify status against source and release evidence. Distinguish research candidates from approved plans; adding a row does not authorize implementation or publication. Keep upstream documentation and attribution intact, and do not duplicate private implementation notes or personal data here.
