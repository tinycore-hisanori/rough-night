# Rough Night

Rough Night runs seeded customer scripts against a local Moonlight Snacks shop. It checks for uncaught page errors, HTTP 5xx responses, duplicate records for one wish, and a page that fails to respond within three seconds. Console errors are evidence, not failures on their own.

Use Node.js 24 with the project dependencies and Playwright Chromium and FFmpeg available. Build `../moonlight-snacks` with `npm run build` there first. Leave its server stopped and port 4100 free. **Every attempt resets the shop database**, including confirmation and shrink attempts. Run one at a time.

```sh
npm run typecheck
npm test
npm run try -- --customer tunnel-rider --level 1 --seed 1
npm run try -- --customer tunnel-rider --level 1 --seed 1 --shrink
```

Choose `tunnel-rider` (lost replies), `cannot-wait` (late replies and cart revisits), `rapid-clicker` (click bursts), or `cat` (keyboard runs without a single wish). Levels range from 1 to 3. Repeat the same customer, level and integer seed to regenerate a script.

`runs/` holds the test definition and numbered attempts with scripts, JSONL action logs, video, observations and verdicts. A failed verdict sets exit code 1. `--shrink` replays three times and reduces the first original rule that failed every time, up to 60 attempts or 15 minutes. To resume programmatically, pass the saved `checkpoint.json` as `options.start` to `shrink` with the same rule and a clean-run callback.

`npm test` uses fakes, not a live shop or browser, and writes `lcov.info`.
