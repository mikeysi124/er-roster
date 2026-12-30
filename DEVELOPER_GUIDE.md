# Developer Guide

Quick-start guide for working on **ระบบจัดตารางเวรอัตโนมัติ** (Automatic Duty Schedule Generator).

---

## Prerequisites

| Tool | Minimum Version | Install |
|------|-----------------|---------|
| Node.js | 22 | [nodejs.org](https://nodejs.org) or `nvm install 22` |
| npm | 10 | bundled with Node |
| Git | any | [git-scm.com](https://git-scm.com) |

---

## Setup

```bash
git clone <repo-url>
cd Web
npm install        # installs runtime + all devDependencies
```

---

## Development Workflow

### 1. Serve locally

```bash
npx serve .
# → http://localhost:3000
```

Open `index.html` directly in a browser as a zero-config alternative.

### 2. Edit & watch Tailwind

```bash
npm run build:watch
# Watches src/input.css → rebuilds dist/output.css on every save
```

`index.html` links `dist/output.css`, so build once before serving. Only classes that exist in Tailwind's default palette work (guarded by `tests/tailwindClasses.test.js`).

### 3. Run tests

```bash
npm test           # built-in runner (run-tests.js) — runs all 58 tests/*.test.js suites; the Playwright e2e suite runs last
```

### 4. Lint & format

```bash
npm run lint       # ESLint — check for errors
npm run lint:fix   # ESLint — auto-fix safe issues
npm run format     # Prettier — reformat all files
```

### 5. Build for production

```bash
npm run build      # generates dist/output.css (minified); the file is committed because GitHub Pages serves it
```

---

## Project Structure

```
Web/
├── index.html          # Single-page app entry point
├── app.js              # Core scheduler logic & UI handlers (~6 100 lines)
├── structuredInputs.js # Structured input components (tag chips, steppers, …), jsArg
├── translations.js     # i18n dictionaries (Thai / English), esc, sanitizeName
├── calendarExport.js   # .ics builder + duty-event collection
├── sw.js               # Service Worker (PWA offline support)
├── manifest.json       # PWA manifest
│
├── src/
│   └── input.css       # Tailwind CSS entry point (@tailwind directives)
├── dist/
│   └── output.css      # ⬅ Generated — do not edit manually
│
├── tests/              # Test suites (*.test.js, run via `npm test`) + domHarness.js helper
│
├── tailwind.config.js  # Tailwind config (darkMode: class, custom colours)
├── postcss.config.js   # PostCSS config (tailwindcss + autoprefixer)
├── .eslintrc.cjs       # ESLint config
├── .prettierrc         # Prettier config
│
├── .github/
│   └── workflows/
│       └── ci.yml      # GitHub Actions: lint → test → build
│
├── DESIGN_SYSTEM.md    # Component classes & design tokens
├── CHANGELOG.md        # Keep-a-Changelog format
├── CONTRIBUTING.md     # Contribution guidelines
├── logic_report.md     # Solver and state deep-dive
├── docs/superpowers/   # specs/2026-11-10-scheduler-logic-design.md (solver design), plans/
├── input/bibliography/ # literaturguide.md (30 sources); BibTeX in output/bibtex/references.bib
└── run-tests.js        # Test runner
```

---

## Key Architectural Rules

1. **Serverless** — All logic runs client-side. No backend, no database.
2. **i18n** — Every UI string uses `data-i18n` (text), `data-i18n-aria` or `data-i18n-title` attributes and a key in `translations.js`. Never hardcode Thai or English text in HTML.
3. **Sanitisation** — Pass user inputs through `esc()` before inserting into the DOM, and strings in inline handlers through `jsArg()`.
4. **Date handling** — Use the `scheduleDates` array, not raw day numbers. Output via `formatShortDate()` → `DD/MM/YYYY`; day/month labels come from the shared `dayName()` / `monthName()` locale helpers.
5. **Dark mode** — Implemented via Tailwind's `darkMode: 'class'`; toggled by `toggleDarkMode()`.
6. **Accessibility** — All icon-only buttons need `aria-label`; all decorative icons get `aria-hidden="true"`.
7. **Config object** — Functions that render or recalculate take the parsed `config` explicitly (from `parseUIConfig()`); they never re-parse the DOM behind the caller's back.

8. **Result snapshot** — The displayed schedule is a self-contained snapshot: `globalResult` holds the config, doctors, dates, month/year it was built with. Anything that renders, exports or edits the displayed result reads it through `resultCtx()` (or `resultConfig()`), never from live inputs, which may have changed since.
9. **Commit-only state** — State tied to a period or doctor list changes only when a solver run commits its result (`runScheduleOnce`): clearing overrides on a period change, adopting `pendingOverrides` and `pendingDays` from an import, and pruning overrides of removed doctors (`pruneOverrides`). A failed or aborted run leaves the old state intact.

---

## Architecture Notes

### Script load order
`index.html` loads, all `defer`: `structuredInputs.js`, `translations.js`, `calendarExport.js`, `app.js`. Scripts share globals, so `app.js` may use everything from the earlier ones (`esc` and `sanitizeName` are in `translations.js`; `jsArg` is in `structuredInputs.js`, resolved at call time).

### Regenerate queue
`window.generateSchedule()` runs `runScheduleOnce()` in a loop. A call made while a run is in progress sets `regenPending` and returns the running promise; the loop re-runs once with the latest inputs. Do not start a second solver run yourself. A custom range with a date missing starts no run of its own, but during a run it still calls it, because the run in progress read the old dates. What is wrong with the dates is said by the run that refuses them. A manual edit or the open roster tick calls nothing: at every pause the run compares the roster on screen with the one it read, and starts over if they differ.

The `.xlsx`, `.ics` and copy buttons write `globalResult`. Leaving a field to press one starts a run, so during a run they are put in `waiting`, with the settings and the choice of calendar at the press, and write the roster it commits. When the settings are others by then, the file is of the roster with that change and the toast says so (`pressedBefore`). A run that commits none drops them, as its own toast says why. A press after such a run writes the older roster still on screen, and `toastWritten()` says so and why. A toast of these buttons, or of the JSON one, takes the place of the run's: give it with `toastWritten()` or `toastFailed()`, which repeat what the run said.

### Undo and overrides
`manualOverrides` is `{day: {slot: name}}`. `pushToUndoStack()` snapshots it (max 20); `undoLastAction()` pops, prunes removed doctors, and `applyManualOverrides()` rebuilds every row from `globalResult.originalSchedule` plus the overrides, so a removed override reverts to the solver's pick. Reset-all (`clearManualOverrides`) does the same locally, with no solver run. Removing a doctor is not undoable.

### Import sanitising and rollback
`importConfigJSON` parses the file, runs `sanitizeConfig(raw)` (shape check, value coercion, `sanitizeName`, id renumbering) and returns `{ok, error}` or `{ok, config, unknownNames, badPairs}`; the last two name what it did not use, in whole or in part, for a toast after the run. It snapshots `getCurrentConfig()` first; if `applyConfig(config)` throws, it re-applies the snapshot and restores `pendingOverrides` and `pendingDays`. Imported overrides sit in `pendingOverrides`, and the file's `realDays` in `pendingDays`, until the next solver run commits. `realDays` may name only the 6 days before the file's own period (`daysBeforePeriod()`). Another day, or a duty that cannot be read, rejects the whole file, as dropping it would lift a rest rule without a word. A day left out counts as `null`.

`getCurrentConfig()` saves the edits and days the next run will use, as the roster on screen is an older one while a run goes on or after one was refused: the overrides of an import that still waits for its run, and none when the inputs name another period than the one edited.

### Solver path
`runScheduleOnce()` -> `parseUIConfig()` -> `generateSingleScheduleCandidate()` x 301 or 402 -> `scoreSchedule()` -> final audit -> commit.

1. **`parseUIConfig()`** reads the DOM once and returns the `config` every later step uses. Fields worth knowing:
   - `minNightShifts` - the night floor ("Minimum shifts per doctor", `#inputMinNightShifts`, UI default 0 in this fork, clamped 0..60, 0 = off). It is forced to 0 for quota rosters and role+shift rosters (a warning toast says they use the legacy solver); standard, role-based and shift-night rosters keep it.
   - `allowExtraNightDoctor` - `#chkAllowExtraNightDoctor` (default on). Lets the floor plan add at most one extra doctor to a night.
   - `floorPlan` - `{baseSlots, required, maxSlots, extrasNeeded, nights, error}`, plus `extraNightDays` on the config. `required` = doctors x floor. Extras are only added as far as needed and are spread across the month and allocated by role need. `error` is set (exact arithmetic, e.g. "Need 70 shifts (...) but only 60 slots + N possible extras = M ... not enough") when the calendar cannot supply the floor, a doctor cannot reach it, or a role cannot be covered; `runScheduleOnce` throws it before any state changes. The "N slots + M extras = total shifts -> X each" note under the results (`#floorPlanNote`) is built from this object.
   - `carryOver` / `periodStart` - `periodStart` is the first date (ISO). `realDays` is the record of every roster ticked with `#chkContinueRoster`, as `dutiesByDay()` gives it: who works each date. On each run `tickedDays()` adds the live `globalResult` (manual edits included) to it if the box is ticked, then what an imported file says of its own days. `carryOver` is `buildCarryOver(realDays, periodStart)`, the last 6 days before the period by doctor, or `null`. The solver and `validateEdits` use it for rest, night->morning and holiday spacing on day 1, and `renderCarryNote()` reports it. After each commit the box is set to whether the new roster is, day for day, the one on record. `offered` is a roster left without the tick that ran up to this period, found through `shownByLastDay`; the button in the note adds its days before this period to the record, except those a ticked roster already has. Of all this `getCurrentConfig()` saves only `realDays`, cut to the 6 days before the period in the inputs: who works that day, or `null` if the roster does not count it. On import a `null` takes the day off the page's record, so the roster comes back the same wherever the file is opened. A file without the key leaves the record alone.
   - `solverSeed` - `hashString()` of the inputs; `config.rng = mulberry32(solverSeed)`. Identical inputs give an identical roster. The search is deterministic, not Monte Carlo.
   - `shiftOffMap` / `seniors` / `nightOptional` / `allowHolidayPairs` - the fork's shift rules, off when a file does not name them. `shiftOffMap` has the keys of `offMap`, but each entry is a shift letter and a name (`'MAnn'`), from off rows with `shifts`; outside shift mode such a row is a whole day off. `slotRules()` picks the slots of a day that only a senior takes (one a shift) and the last night slots, which may stay empty (`'-'`). The last three are not in `solverSeed`, but the rows of `offData` are: a row without barred shifts must not get a `shifts` key, or older files would come back with another roster.
   - Off Duty Period: the UI is 0-based (0 = no gap, 1 = one day off); `offDutyPeriod` inside the solver is UI + 1. Exports carry `configVersion: 2`; `applyConfig` subtracts one from older files.
   - Slot counts are clamped (default pool 1..10), NaN/negative never throw; impossible dates (31/02) and start > end are rejected. Per-day slot overrides in a custom range are matched by `normalizeSlotKey()` to `YYYY-MM-DD` (input may also be `DD/MM/YYYY` or a day number).
2. **`generateSingleScheduleCandidate(randomness, config)`** is one greedy pass. Level 1 is strict. With Allow Blank Days off, a must-fill cascade (levels 2-5) relaxes spacing/holiday, conflicts, day-before-off and the special-doctor rule in turn, but tries the held-back special doctors before it breaks a conflict; with it on there is no cascade and unfillable slots become shortages. The locked pick, and the normal pick when there are no quotas or floor, pass over a doctor whose pick would leave more of the day's slots empty than a greedy plan does (`crowdsOut`). Once the roster has a conflict pair, seniors or a shift off that day, this covers every doctor. Under quotas or a floor both of these widen only in the `keepRoom` passes (step 4), because stepping aside today can cost a duty later. Every relaxation is pushed to `relaxations` as `{kind, level, ...}`. In floor mode (`minNightShifts > 0`) the cascade still runs but never relaxes the rest rule (`restBroken`): a slot that cannot be filled without breaking rest stays a shortage, and the final audit then refuses. Shift-night floor ranking is by slot kind, so day slots keep below-floor doctors free for nights. A remaining-availability cache keeps 90-day quota runs fast.
3. **`scoreSchedule()`** - shortages -15000 each; night slots left empty as allowed -10000 each; floor shortfall -100000 per missing shift (effectively lexicographic); relaxations via `RELAX_PENALTY` (conflict 50000, dayBeforeOff 5000, spacing 1000, special 1000); then fairness (std-dev of totals, holidays, weekdays) and pairing terms.
4. **Search** - one baseline pass (randomness 0) plus 300 seeded passes (0.85); the highest score wins. A conflict pair, seniors or shifts off, under quotas or a floor, add 101 passes with `config.keepRoom` after the first 301. One of those wins only with a higher score and no higher total of pairs together, empty slots or missed duties (`noWorse`). The totals are taken before manual edits are put back, and a duty can still move from one doctor to another.
5. **Final audit and commit** - in floor mode, any remaining shortage or per-doctor shortfall throws, naming the days or doctors. On success `globalResult` is built (with `relaxations`), overrides are re-validated by `applyManualOverrides` and invalid ones dropped with one toast (same on import and undo), and `globalResult.carryOver` is rebuilt. The success toast shows the warning count; `renderRelaxations()` lists each relaxation per day in `#relaxationPanel` (`aria-live`). `quotaShortText(config)` names the doctors below their quota: the closing toast carries it instead of the success wording, and `renderSummaryTable()` puts it in `#quotaNote`, so every path that recounts duties (edit, undo, reset, language) updates it.

### Validator API (manual edits)
- `validateEdits(config, edits)` - `edits` is `[{day, slotIndex, doc}]`. Simulates the whole final state (so a drag/drop swap is judged as a pair) and returns `{ok: true}` or `{ok: false, reason, detailKey, params}`. Rules: duplicate, conflict, role, off request, rest, holiday, night->morning, quota, night cap, floor, shiftOff, senior.
- `validateManualAssignment(config, day, slotIndex, newDoctor)` - one-edit wrapper over `validateEdits`.
- `shownAfter(config, edits)` - the edited days as they will show, every slot, for `validateEdits` and for the table. In shift mode an emptied slot is `SHORTAGE_MARKER` unless the night can spare it. Never store its result in `manualOverrides`: they keep the `'-'` the user picked.
- `window.applyPairedEdits(edits)` - edits use `{day, slotIndex, docIndex}` (`-1` = shortage, `<-1` = empty). Validates first, shows `toastEditRejected` on failure and changes nothing, else pushes one undo snapshot and applies all edits.
- Every edit path (dropdown, drag/drop, person view, mobile sheet, reset-to-auto) must call a validator before mutating. Rejection text comes from `editReason_*` / `editDetail_*` keys in `translations.js` (Thai and English).

### Service worker (`sw.js`)
Install pre-caches the local files and pinned CDN files (`Promise.allSettled`, so one failed request does not abort). Same-origin GETs are **network-first** (`cache: 'no-cache'`), falling back to the cache; CDN files are cache-first. Only `http(s)` GETs are handled. On activate, caches starting with `doctor-scheduler-` other than `CACHE_NAME` are deleted. **Bump `CACHE_NAME` and the precache list whenever you add or rename a shipped file.**

### Tests
Each `tests/*.test.js` is a standalone Node script. Older suites mock `document` and eval `app.js`; newer ones boot the real `index.html` plus the four scripts in jsdom via `tests/domHarness.js`, which is not itself a test. Harness exports: `loadApp()`, `reset(w, doctors)` (known state: 4 doctors, Jan 2026, optional rules off), `setInput`, `settle`, `snap`, `importJSON`, `runner(label)`, `sleep`, and `validIdx(w, day, slot, prefer)`, which returns a doctor index the validator accepts for that slot (use it so UI-edit tests do not hit a rejection by accident). Toasts are recorded in `w.toasts` instead of rendered; after `drawToasts(w)` they are rendered too, and the function it returns reads the text on screen.

`tests/playwrightE2e.test.js` drives system Chrome through `playwright-core` (`/usr/bin/google-chrome`, or set `CHROME_PATH`); `run-tests.js` sorts any file matching `e2e` to run last.

`run-tests.js` runs every suite in a child process and fails it on a non-zero exit, a `FAILED` line, `UNHANDLED`, a line-start `TypeError`/`ReferenceError`, or a timeout (180 s, override with `TEST_TIMEOUT_MS`). Any suite that evals app code must also load `calendarExport.js`.

### Adding a test
1. Create `tests/<name>.test.js`; the runner picks up every `*.test.js`.
2. `const { loadApp, reset, settle, setInput, snap, runner } = require('./domHarness');` boot with `const w = await loadApp();`, call `reset(w)`, set inputs with `setInput`, run `w.generateSchedule()` then `await settle(w)`.
3. Use `const { test, done } = runner('name')`, wrap each case in `await test('...', async () => {...})`, and end with `done()` (exits non-zero on failure). Read results through `snap(w, 'globalResult...')`.
4. Evals of app code must also load `calendarExport.js`.

### Adding a translation key
1. Add `key: '…'` to **both** the `th` and `en` objects in `translations.js`.
2. Use it with `data-i18n="key"` (text), `data-i18n-aria="key"` or `data-i18n-title="key"` in HTML, or `translations[currentLang].key` in JS.
3. Keep Thai copy free of `" / English"` duplicates (`tests/translationsCopy.test.js` fails otherwise); one language per string.

---

## CI/CD

The GitHub Actions workflow (`.github/workflows/ci.yml`) runs automatically on every push and PR:

1. `npm ci` — clean install
2. `npm run lint` — ESLint check (fails on error)
3. `npm test` — full test suite (fails on any failing test)
4. `npm run build` — Tailwind CSS build (fails if config is broken)

---

## Releasing

```bash
git tag -a v1.7.0 -m "chore: SEO, Tailwind refactor, accessibility, CI"
git push origin v1.7.0
```

Update `CHANGELOG.md` following [Keep a Changelog](https://keepachangelog.com/en/1.0.0/) before tagging.
