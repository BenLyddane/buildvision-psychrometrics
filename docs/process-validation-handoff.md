# Process defaults and validation handoff

Status: finished editing. Ready for the coordinator's combined validation and release. No push or deployment was performed by this chat.

## Changes

- Reset restores the selected process. Custom starts with two valid states. Preset selection clears process-specific units, pending edits, mixing settings, and obsolete airflow references.
- Modeled process edits retain their preset as the Reset target. Delayed input-property defaults cannot affect a different process.
- Cooling, heating, evaporative, and humidification defaults use the entering state and respect supported limits. Quick actions share those defaults.
- Custom Add Step is mounted in the visible workbench, outside the hidden state-tools container.
- One shared error presenter highlights affected inputs and process tabs, reveals the failing step, preserves accessible descriptions, and clears annotations on correction or reset.
- Error locations survive airflow preflight, mounted wheel return controls, unit changes, and custom step creation. Superseded requests cannot highlight obsolete errors.
- Detailed messages no longer repeat in the editor, form, airflow status, or process diagram.
- Backend errors preserve existing detail responses and add structured field paths. Saturated RH and pressure-boundary roundoff no longer reject reusable valid results.

## Files edited by this work

Frontend:

- `public/app.js`
- `public/process-controls.js`
- `public/process-actions.js`
- `public/process-workspace.js`
- `public/process-workspace.css`
- `public/process-visuals.js`
- `public/flow-controls.js`
- `public/mixing-airflow.js`
- `public/index.html`
- `public/validation.js` (new)
- `public/validation.css` (new)

Backend:

- `app.py`
- `psychro/engine.py`
- `psychro/input_errors.py` (new)

Tests:

- `tests/test_process_defaults.cjs` (new)
- `tests/test_validation.cjs` (new)
- `tests/test_input_error_locations.py` (new)
- `tests/test_process_controls.cjs`
- `tests/test_process_actions.cjs`
- `tests/test_process_control_lifecycle.cjs`
- `tests/test_flow_controls.cjs`

The shared checkout contains other concurrent work. Existing and concurrent edits in these files were preserved.

## Verification

- Full JavaScript suite: 203 tests passed.
- Full Python suite during backend audit: 2,372 passed. After the final pressure adjustment, 46 relevant error-location and preset tests passed.
- All nine process choices passed selection and Reset in both SI and IP in headless Chromium.
- Browser cases passed for custom supersaturation, cooling moisture addition, heating below dew point, native ranges, humidifier saturation and zero addition, mixing zero flow and invalid state, mounted wheel return inputs, purge limits, zero return airflow, missing supply airflow, hidden failing steps, unit changes, custom Add Step validation/cancel/success, and mobile highlighting without horizontal overflow.
- All 64 preset/unit/pressure boundary combinations passed. No unhandled exceptions in 1,116 state-pair boundary cases.
- `git diff --check` passed. The temporary local verification server was stopped.

Remaining concern: physically incompatible custom wheel conditions can still be rejected by the ideal no-condensation/no-frost model. They now identify the affected fields. Canonical wheel presets pass. The combined release still belongs to the coordinating chat.
