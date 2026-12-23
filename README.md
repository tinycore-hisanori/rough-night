# Rough Night

**Phones get drop tests. Your web app gets a rough night.**

A crew of agents tortures a web app while you sleep, repairs what breaks, checks the repair, and then sends the same difficult customer back in. In the morning you get a test certificate.

[Watch the video (2:29)](https://github.com/tinycore-hisanori/rough-night/releases/download/night-2026-12-23/rough-night-demo.mp4) · [Night log](runs/2026-12-23T01-09-32-044Z/night.jsonl) · [Certificate with recordings](https://github.com/tinycore-hisanori/rough-night/releases/tag/night-2026-12-23) · [SonarQube](https://sonarcloud.io/project/overview?id=tinycore-hisanori_rough-night)

## One real night

We asked Tirion for an ordinary snack shop, [Moonlight Snacks](https://github.com/tinycore-hisanori/moonlight-snacks), and planted no bugs. All of its tests passed. Then the crew ran from 10:09 to 16:39 (JST) on 23 December 2026, with nobody at the desk.

| | |
|---|---|
| Unattended | 6 h 30 min, longest gap in the log 60 s |
| Tests | 366 |
| Failures found | 2, both double orders |
| Repairs kept | 2, both passed the quality gate and the return visit ([pull request](https://github.com/tinycore-hisanori/moonlight-snacks/pull/2)) |
| Undone, crashed, left for a person | 0 |

Both failures were found and repaired in the first 13 minutes. The other hours checked, with new seeds, that they stayed repaired. The Director's answer was unusable 22 times; each time the built-in plan took over. The night ran at commit `a5c2709`. The five SonarQube findings fixed after it do not change the crew's behaviour.

In a rehearsal, one repair passed every test and the quality gate, and the same customer still broke the shop. The crew undid it. Clean code is not the same as a happy customer.

**Pull the plug:** in a separate short run, the process was killed in the middle of `shrink` and resumed at the same customer and step. The console output and log are in [evidence/plug-recording.json](evidence/plug-recording.json).

<img src="evidence/certificate.jpg" alt="The certificate of the night: passed after repair, 366 tests, 2 failures found, 2 repaired" width="600">

## How it works

Rough Night runs reproducible Playwright customer scripts against **Moonlight Snacks** on `localhost:4100`. It checks for uncaught page errors, HTTP 5xx responses, more new records than distinct customer wishes, and a page that fails to respond within three seconds. Console errors are evidence, not failures by themselves.

Choose `tunnel-rider` (lost replies), `cannot-wait` (late replies and cart revisits), `rapid-clicker` (click bursts), or `cat` (keyboard runs without a named wish). Levels range from 1 to 3. Repeat the customer, level and seed to regenerate the actions, not necessarily their timing or outcome.

## Setup

- Use Node.js 24, npm, Git with a commit identity, and installed dependencies in both this checkout and `../moonlight-snacks`. Playwright Chromium and FFmpeg must be available. Stop the shop and leave port 4100 free. Run one job at a time.
- For a night, the shop must have a local `main` branch. The crew creates `runs/<nightId>/target` as a Git worktree on `rough-night/<nightId>` from that branch, links the shop's `node_modules` by directory junction, and builds there. Uncommitted shop edits are not copied. **Every browser attempt resets the database in the checkout being tested.**
- Configure headless Tirion with a working model. Set `TIRION_PATH` to the executable or use `%LOCALAPPDATA%\Programs\tirion\tirion.exe`. If your Tirion configuration is outside the default home, set `TIRION_HOME` to that directory before starting the night. Omega uses Tirion rather than a separate model API key.
- Optional: set `SONAR_HOST_URL` and `SONAR_PROJECT_KEY` (and `SONAR_TOKEN` if needed) for the Director's issue list (up to 100 open issues per batch). Missing or unavailable issue data yields an empty list.
- Only for `--publish`: configure noninteractive push access to the shop's `origin`, authenticated GitHub CLI (`gh`), and a SonarCloud Code Analysis check on the PR. Publishing sends the branch to the remote. Nothing merges automatically.

## Commands

Run from this repository. Replace `<nightId>` with the name printed at startup.

```sh
npm run typecheck
node --test --test-isolation=none
npm run night -- --hours 6.5
npm run night -- --hours 6.5 --publish
npm run night -- --resume <nightId>
npm run certificate -- <nightId>
```

The two start commands are alternatives. A live PID lock refuses another start. If a night was interrupted, a plain start prints its resume command and exits. `--pace <seconds>` sets the minimum interval between case starts (default 60, 0 disables waiting). Waiting counts toward the budget and heartbeats continue. A fresh-seed check after repair starts immediately. Resume retains the original pace, working-time budget and publishing choice. The loop finishes an active case and its fresh-seed check even if the budget expires. Five consecutive case crashes end the night early.

For a single script **outside the night worktree**, build `../moonlight-snacks` there with `npm run build` first. These commands reset the **original demo database** and do not run the repair crew:

```sh
npm run try -- --customer tunnel-rider --level 1 --seed 1
npm run try -- --customer tunnel-rider --level 1 --seed 1 --shrink
```

`try` saves numbered attempts under `runs/` and sets exit code 1 for a failed verdict. `npm test` also enables coverage and writes `lcov.info`. The crew tests use fakes and simulated interruptions, not live model, browser or publishing calls.

## The crew

1. The Omega **Director** uses customer/level summaries and any Sonar issues to plan up to 12 cases. After one retry, a bad answer falls back to untested combinations first, then fresh seeds.
2. Each case runs an Omega workflow: `torture → judge → confirm → shrink → inspect → repair → verify → gate → retest → record`. Settled cases skip unnecessary steps. An original rule must fail in all three clean replays. Shrinking tries to remove actions while preserving that rule, up to 60 tries or 15 minutes. The shortest script found isn't guaranteed minimal.
3. The **Inspector** classifies the reduced failure as `bug`, `expected` or `needs-human`. Only a bug goes to **Tirion** for a small root-cause fix and a regression test. Each editor call has a 15-minute timeout. Two unsuccessful attempts restore the last good commit and leave the case for a person.
4. Verification builds and runs the shop tests, checks that the test count didn't drop, and checks the worktree and original checkout before committing with `Rough-Night-Case: <id>`. With `--publish`, the crew pushes, creates or reuses the night PR and waits up to ten minutes for the matching check on that exact commit. A red or timed-out gate or a failed retest triggers a revert commit.
5. Both the full and reduced scripts must pass. If a retest fails with an attempt left, Tirion gets the undone diff, both outcomes and the full script. The retry starts from the revert and uses a separate `<id>-retry` trailer, with verification, gate and return visits checkpointed inside `retest`. A green gate gives `fixed`; skipping publication gives `fixed-unverified`. The next case checks the same customer and level with a fresh seed. Later cases use the same worktree with retained fixes.
6. The **Reporter** opens the morning report in at most 90 words using the recorded findings, outcomes, customers and local shift times. Missing or unsupported numbers, omitted failures or a failed call select a sentence template. The automatically generated `runs/<nightId>/certificate.html` can be rebuilt from `night.jsonl` alone. Keep the evidence folders alongside it for relative video links. Ordinary passing videos are deleted; failure and retest videos are retained.

## Pull-the-plug check

1. Start a disposable night without publishing. Watch `runs/<nightId>/night.jsonl` for `shrink` with status `started` and wait for progress in `<case>/state.json`. On a separate trial, interrupt `repair` instead. These steps require a confirmed failure and, for repair, a bug decision.
2. Abruptly terminate the night process tree (the Node PID is in `runs/night.lock`). Make sure the old editor and server are stopped before resuming. Leave the lock, worktree, log and checkpoints in place.
3. Run the resume command. Check for `resumed` with the interrupted case and step. Completed steps should not start again. Compare shrink progress, and inspect the worktree Git log for at most one commit per repair trailer (`<id>` and, only after a failed retest, `<id>-retry`). An interrupted editor consumes an attempt; its incomplete patch is discarded before retrying.
4. Open the certificate and check the stop interval, gate, retests and clip links. The clock estimates downtime from the last logged event, with a heartbeat every minute.

## Limits

Use a trusted demo checkout. Browser targets are local, but Tirion's model provider, configured Sonar lookup and optional publishing may need connectivity. The repair tool list excludes shell and network tools; this is not an OS network sandbox. Worktree checks and a metadata fingerprint of the original shop (including shared dependencies, excluding Git metadata) are not a machine-wide file audit. Test counts cannot prove that a regression test is meaningful. Review the branch, evidence and any failed revert push before merging. Worktrees and branches remain for that review.

## Built with

- **[Tirion](https://www.sonarsource.com/)** wrote the crew, its tests and the demo shop. It also makes the repairs at night and answers for the three agents.
- **[Omega](https://www.npmjs.com/package/@future-agi/omega-core)** runs the agents and the checkpointed workflow.
- **SonarQube Cloud** decides whether a repair may stay.
- **Claude** was used for planning, prompts, checks, this README and the video. The voice in the video is Kokoro text-to-speech.

MIT licence.
