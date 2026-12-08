# Streamlined psychrometric workspace

Implemented with an individual implementation subagent for each of the fourteen UX proposals, plus a dedicated mixing-airflow subagent. All feature modules are integrated into the existing vanilla JavaScript app. Existing concurrent work on independent property pairs, per-field units, process settings, equation units, and solver accuracy is preserved.

## User workflows

- Persistent input/chart/results workspace with editable fullscreen, compact toolbar, state selection, zoom and pan.
- Contextual calculators prefilled from the selected state pair, with favorites and recent tools.
- Continue a solved point through cooling, heating, evaporative cooling, humidification or mixing. Branches preserve the selected source's actual dry-air mass flow; appends preserve the existing reference state.
- Enter process airflow in CFM, L/s, m³/s, kg/s or lb/min. Volume inputs use the selected reference state's actual specific volume.
- Mixing accepts an independent airflow and arbitrary valid property pair for each entering stream. Mixed air is solved by dry-air mass, enthalpy and water-vapor balance. The UI exposes weighted contributions and leaving volume flow.
- Compact state chain with a single selected editor. Modeled process step settings show one selected step at a time. Mixed air and modeled outputs remain calculated results.
- Local draft recovery, named setups, recent locations and remembered preferences. Mere field focus or location search does not discard a pending draft. Process step drafts require Apply Process; saved setups contain the applied recipe.
- Copy a value, a complete state or a table suitable for spreadsheet paste, with units and a manual clipboard fallback.
- DB + RH, DB + WB, DB + DP and h + W shortcuts preserve the solved state.
- Explicit units typed into property fields, such as `75 F`, `24 C` or `65 gr/lb`, normalize on commit and reject incompatible units.
- Undo/redo for meaningful workspace changes, while native text input undo remains available.
- Compact Connect disclosure for the MCP endpoint.
- Mobile Inputs, Chart and Results tabs with a persistent selected-state summary.
- Baseline comparison with SI/IP-safe differences and compatible process load comparisons.

## Integration fixes

- Location selection recalculates the current mixing/process route.
- Snapshot restoration explicitly resets pending process editor state, so Undo or loading another setup cannot retain an unrelated draft.
- Asynchronous process operations cannot overwrite a newer restore.
- Mixing always clears an unrelated modeled recipe.
- Fullscreen uses the same live nodes; exports retain their original report layout. Live SVG framing clips report furniture that would otherwise appear in mobile letterboxing.
- Versioned frontend asset URLs prevent cached scripts from mixing incompatible releases.

## Verification

- Python suite: 1,407 passed (one existing Starlette/httpx deprecation warning).
- Node suite: 48 passed, covering conversions, flow bases, mixing endpoints, process payloads, unit entry and baseline differences.
- All 41 referenced local CSS/JS assets exist without duplicate tags; loaded JavaScript syntax checks pass.
- Browser checks: desktop and 390px mobile layouts, current-state continuation, actual per-stream CFM and h + W mixing, SI/IP preservation, typed units, Undo, process parameter edits, restoring a saved setup over unapplied edits, calculator prefills/favorites, baseline pin/compare, copied state text and fullscreen editing.
- No deployment performed. Local preview uses port 8011.
