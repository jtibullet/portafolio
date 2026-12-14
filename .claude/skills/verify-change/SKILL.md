---
name: verify-change
description: Verify a change to the portfolio app end to end before calling it done. Use after any code change, especially UI.
---
Do not call a change finished because the edit succeeded. Run these steps in order:

1. `npm run lint` – zero TypeScript errors.
2. `npm test` – all tests pass; new engine logic has new tests.
3. `npm run build` – succeeds.
4. `npm run smoke` – starts the production server and opens the app in Chromium in
   ES and EN, light and dark, desktop and mobile (390px). Must report: 0 console errors,
   0 page errors, no horizontal scroll, no "NaN"/"undefined" text.
5. UI changes: take screenshots before/after (`deviceScaleFactor: 1`), look at them, and check the
   changed control actually changes state.
6. Numbers: any new metric must be sanity-checked against a hand calculation or a known reference.
7. i18n: every new string exists in `es.ts` and `en.ts`.

If any step fails, fix and restart from step 1. Stop after 5 failed attempts and report the blocker.
