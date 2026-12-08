# Bug review and browser saving removal

Implementation is finished in this chat. Existing concurrent work was preserved. No commit, push or deployment was performed here.

## User-requested removal

- Removed the Saved menu, Resume action, named setups, autosaved browser drafts, recent-location storage, remembered preferences, and the unused persistent calculator-shortcuts implementation.
- Deleted `public/saved-workspaces.js`, `public/saved-workspaces.css`, `public/calculator-shortcuts.js`, and `public/calculator-shortcuts.css`.
- Removed their asset references and the unused `startNew` API. Updated README and module documentation.
- Session-only undo/redo, switching tabs, pending process edits, download exports, and share links remain available.
- No browser storage is read or written by the remaining application code. Previously stored browser values are never restored.

## Confirmed bugs fixed

- Calculation preparation retains its own abort signal, stops when superseded, and suppresses outdated failures.
- Failed process creation restores the prior valid calculation's export controls.
- Export preparation rejects results when inputs or chart options changed during its request.
- Delayed location responses and errors cannot overwrite subsequent edits.
- Restoring session history validates the entire snapshot before mutating the workspace.
- Pending process edits, including blank fields, survive tab changes, unit conversion and undo/redo.
- Mixing balances and stream contributions become pending after inlet or atmosphere edits.
- Tiny nonzero input values use scientific notation when two-decimal display would hide them as zero.
- Copy State retains numerical precision. The manual copy dialog handles Tab and Escape before fullscreen controls.
- Comparing states cancels a pending calculator open so it cannot replace the comparison later.
- Mobile calculator overlays disable covered controls. Closing them restores the active pane, including charts and results nested inside the process input pane. Process rerenders reapply the overlay access rules.
- Valid mixing at the supported temperature endpoints survives floating-point roundoff without widening the physical limits.
- Valid long Unicode process labels produce replayable share links through bounded compression. Existing links and calculation IDs stay compatible; malformed compressed inputs remain rejected.

## Files owned by this review

- Backend: `psychro/engine.py`, `psychro/service.py`.
- UI behavior: `public/app.js`, `public/input-units.js`, `public/process-controls.js`, `public/mixing-airflow.js`, `public/mixing-airflow.css`, `public/context-calculators.js`, `public/copy-results.js`, `public/mobile-workspace.js`, and the mobile accessibility integration in `public/process-workspace.js`.
- Integration and cleanup: `public/index.html`, comments in `public/workspace-layout.js`, `public/atmosphere-controls.js`, `public/flow-controls.js`, the four deleted saving files, README and the workspace/module documentation.
- Regressions: `tests/test_app_lifecycle.cjs`, `tests/test_copy_results.cjs`, `tests/test_mobile_workspace.cjs`, `tests/test_workspace_tabs.cjs`, `tests/test_process_control_lifecycle.cjs`, `tests/test_mixing_airflow.cjs`, `tests/test_number_display.cjs`, `tests/test_engine.py`, and `tests/test_backend_security.py`.

These files also include earlier work from other chats. The list identifies this review's scope, not exclusive authorship of their complete Git diffs.

## Verification and release handoff

- `node --test tests/*.cjs`: 225 passed after all application edits and saving removal. Log: `/tmp/psychro-review-node.txt`.
- Asset verification: all 58 unique referenced JS/CSS files exist, no duplicate asset tags, the two shared-chart templates match, and every top-level public JS file parses.
- Persistence scan: no remaining `localStorage`, `sessionStorage`, `indexedDB`, saving-module references or `startNew` calls in public application files.
- `git diff --check`: passed.
- Baseline Python run before fixes: 2,418 passed. Backend post-fix focused runs: 283 passed and 87 passed. Compressed chart HTML, chart SVG, process SVG and JSON replay returned HTTP 200.
- Final combined Python run: 2,449 passed, 4 failed, with the existing Starlette/httpx deprecation warning. Log: `/tmp/psychro-review-pytest.txt`.
- The four failures are report-text assertions in `test_no_heat_load_is_invented_for_single_state_or_mixing`, `test_edited_reheat_survives_public_recipe_round_trip_and_export_links`, and both SI/IP cases of `test_wheel_exports_include_both_streams_all_properties_and_transfers`. Export code and tests were concurrently changing during this run. Hash comparison detected changes in `psychro/exports.py`, `psychro/mcp_server.py`, and `tests/test_exports.py`. These files are owned by the separate export work, and were not modified to bypass the failures here.
- The release coordinator received these exact failures and owns their resolution plus the final frozen Python run, HTTP smoke checks, browser verification and deployment.
- No browser-control tools were available in this chat. Suggested final visual checks: no Saved/Resume controls after reload, mobile Process Chart followed by calculator open/close, invalid mobile inputs behind a drawer, and manual clipboard fallback inside fullscreen.

Only this internal handoff document was written after the final automated verification. This review's application edits are frozen.
