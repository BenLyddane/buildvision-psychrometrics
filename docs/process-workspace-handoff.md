# Horizontal process workspace integration

The existing process parameter editor owns numeric state, validation, unit conversion, live calculation, undo checkpoints and request races. The horizontal workspace can move its DOM without reimplementing solver behavior. Do not clone controls or change API values in layout code.

## Stable elements

- `#process-parameter-editor` is the persistent editor root. It may be reparented into the equipment column. Its children are rebuilt on recipe, type, unit and selected-step changes.
- `#state-inputs` remains owned by the main application and can be moved to the entering-air column.
- `#workspace-process-visuals` is the server-rendered diagram panel. `PsychroProcessVisuals.render(container, diagrams, {result})` is available for additional diagram mounting.
- Wheel exhaust fieldsets have `.process-wheel-exhaust[data-process-exhaust-step="0"]`, using a zero-based process step index. Use the supported mounting method below, rather than reparenting these fieldsets directly.

## Process control API

`window.PsychroProcessControls` exists when the script has loaded. Wait for `psychro:ready` or a render event before using DOM-dependent methods.

- `getDraft()` returns a deep copy of the current process recipe, or `null`. It includes `units`, `initial` and `steps`. It can contain blank values during editing. Mutating the copy has no effect on the live recipe.
- `getSelectedStep()` returns the zero-based selected process step.
- `selectStep(index)` selects an existing step and renders its controls. It returns `false` for an invalid index. It does not select an air state or recalculate. Calling it for the already-selected step does not render again.
- `isDirty()` is true while edited process parameters have not produced a current successful result.
- `isBusy()` is true while a process calculation request is in flight.
- `apply()` immediately validates and calculates the current draft. Ordinary editing already auto-calculates after a 250ms debounce.
- `mountWheelExhaust(container, stepIndex = null)` moves the existing wheel exhaust fieldset into the supplied DOM element. `null` for the index follows the selected step. The element must be attached to the document. It returns whether a matching fieldset was moved. It remembers the target and remounts fresh controls after every editor render. Use a dedicated container; other children are preserved.
- `mountWheelExhaust(null)` restores the fieldset to its original editor position and clears the external mount.

Mounted exhaust controls retain their numeric/unit/property listeners, validation, focus restoration, debounce and undo behavior. Delegation is scoped to the persistent editor root and its currently mounted exhaust fieldset. The same inputs are included in validation even when outside the original form.

## Lifecycle events

Lifecycle events are dispatched on `document`, with `detail = {host, stepIndex, draft, dirty, busy}`. The `draft` is a deep copy.

- `psychro:process-controls-before-render`: the mounted exhaust fieldset has been restored to the editor, and children are about to be rebuilt. Use this to release any references to child controls.
- `psychro:process-controls-after-render`: editor children are current and the remembered exhaust target has been remounted. This also fires when the editor becomes empty.
- `psychro:process-controls-rendered`: alias dispatched immediately after `after-render`, with the same payload. It also fires for empty renders. Subscribe to either completion event, rather than both.

Listeners must not call rendering methods unconditionally, which would recurse. `selectStep` is a no-op when the index is already selected. Reparenting `#process-parameter-editor` itself does not require rendering.

`psychro:process-status` has `detail = {message, error}` and reports calculations, edits and validation problems. `psychro:result` remains the authoritative successful result event. Numeric edits do not rebuild controls, preserving keyboard and slider focus while requests run.

## Example

```js
const controls = window.PsychroProcessControls;
centerColumn.append(document.getElementById('process-parameter-editor'));
controls.mountWheelExhaust(exhaustInletContainer);
document.addEventListener('psychro:process-controls-after-render', ({detail}) => {
  exhaustInletContainer.hidden = detail.draft?.steps[detail.stepIndex]?.kind !== 'wheel';
});
```

## Diagram/export behavior

`process_diagrams` contains the server SVG plus structured streams, metrics and equations. The UI renders SVG as an image data URL, compatible with the current CSP. Process SVG/PNG links use `process_diagram_url` and `process_diagram_png_url`. Equation PNG downloads use the exact fresh calculator request, including `diagram_units`, via `POST /api/equations/export?format=png&scale=3`.

The new process visual assets and the process controls stylesheet must remain loaded. The horizontal workspace may override layout styles but should preserve stale/pending states, disabled stale export controls, reduced-motion handling and readable mobile overflow.
