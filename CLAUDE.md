# Quant Portfolio – project rules

Stack: React 19 + Vite + Tailwind v4 + Recharts, Express `server.ts` (esbuild -> `dist/server.cjs`),
yahoo-finance2, better-sqlite3, quadprog. Spanish is the default UI language, English is optional.

## Layout
- `src/engine/*`: pure functions (no React, no I/O). Every new engine function gets a Vitest test.
- `src/worker`: heavy jobs run in a Web Worker (`jobs.ts`).
- `src/components/<tab>/`, `src/hooks/`, `src/i18n/{es,en}.ts` (`en.ts` is typed from `es.ts`: add every key to both).
- Methodology text lives in `MethodologyModal.tsx` (ES array, then EN array: keep both in sync).
- Dark mode uses CSS variables; charts use `src/lib/chartTheme.ts`.

## Definition of done (loop exit criteria)
A change is NOT done until `npm run verify` exits 0 (lint + tests + build + browser smoke).
For UI changes also follow `.claude/skills/verify-change/SKILL.md`.
If a step fails: fix and restart from step 1. Never report partially verified work.
Cap: stop and report after 5 failed attempts on the same failure.

## Rules
- Never commit secrets (API keys, passwords). Use environment variables; document them in README.
- Never skip or delete a test to get green.
- Yahoo Finance is unreachable from the cloud sandbox: tests use synthetic data. Real-data checks run on the user's PC (`npm run check:live`).
- Ask before merging any PR or creating paid/external accounts.
- Review code you wrote with a fresh-context reviewer (`/code-review`) before opening a PR.
- When a bug is found, add a regression test and, if it reveals a pattern, add a rule here.
