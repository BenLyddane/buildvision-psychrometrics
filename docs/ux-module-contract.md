# Workspace UX integration contract

Root owns public/app.js, public/index.html and global integration. Feature agents own ONLY their named new JS/CSS files unless explicitly assigned another file. Do not revert existing changes. No em dashes. Use BuildVision Inter, indigo, neutral borders, 6-8px corners. Avoid new icons unless Lucide. Feature scripts load before app.js (defer); initialize on document event `psychro:ready`. `window.PsychroApp` exists then. Also support immediate setup if API already exists. Root adds script/CSS tags. Never use browser automation outside CUA. Shared charts need not load these workspace-only feature modules.

## API supplied by root
- getSnapshot(): deep copy {version:1, units:'IP'|'SI', mode:'point'|'process', preset:string, states:[{label,firstProperty,firstValue,property,value}], selectedIndex:number, atmosphereMode:'pressure'|'elevation', atmosphereValue:string, massFlow:string, mixingFraction:string (percent), chartOptions:{layers,show_logo}, locationId:string|null}. Fields can be blank strings while editing.
- getResult(): most recent calculation result (read only). Use isFresh() before using it for downstream work. result.states use result.units.system; pressure/flow share that unit system. state includes dry_bulb,wet_bulb,dew_point,relative_humidity,humidity_ratio,enthalpy,specific_volume,density,label.
- isFresh(): true when last calculation matches current inputs.
- getSelectedIndex(): current selected state index.
- selectState(index): select plot/readout/editor, emits selection.
- updateState(index,patch,{label='Edit state'}={}): record beforechange, patch form state, rerender and recalculate.
- setPair(index,firstProperty,property): changes both known properties using current calculated values, preserves state. Returns false if no fresh solution or invalid pair.
- duplicateState(index): clone current input, select clone, change to custom process and calculate.
- removeState(index): remove state, never last, undoable.
- applySnapshot(snapshot,{label='Restore setup',record=true}={}): validate and restore inputs/options, recalculate. No need to persist result.
- startNew(): undoable fresh point calculation retaining current units.
- setMassFlow(value): value in current UI mass units, no undo event for internal derived-flow updates, recalculates preserving preset/active recipe. Avoid loops by checking equality.
- execute(endpoint,payload,{label='Create process'}={}): async call existing /api/simulate, /api/mix, /api/calculate, with supplied full payload. Records beforechange and replaces workspace with result's inputs/states, sets process mode. Returns result. Errors throw, stale earlier request ignored. Current state may include two arbitrary properties. Prefer canonical {dry_bulb,humidity_ratio} from fresh result.
- selectLocation(id): apply design condition via existing flow. Returns Promise.
- notify(text): toast visible in fullscreen.
- refresh(): recalculate.
- checkpoint(label): dispatch beforechange current snapshot before DOM changes (undo integration).
- getExtras(), setExtra(key,value): JSON feature state included as snapshot.extras for draft/history. setExtra emits change (no beforechange).
- convertProperty(value, property, fromSystem,toSystem)
- on(name,callback): subscribe events below, return unsubscribe.

## Events on document (CustomEvent.detail)
- psychro:ready {api}
- psychro:inputs {snapshot}, after input form rebuilt
- psychro:change {snapshot}, any input/options change
- psychro:result {result,snapshot}, after successful calculation; fresh.
- psychro:selection {index,result,snapshot}
- psychro:beforechange {label,snapshot}, before user mutation. Undo agent stores snapshots. Programmatic restores record:false skip.
- psychro:location {location}, when selected location fetched

## Stable DOM / shared module contracts
- .chart-workspace remains persistent fullscreen root.
- .input-panel / #process-form / #state-inputs are existing inputs; layout agent reparents .input-panel into .workspace-body with #workspace-chart-pane containing #chart-view. All main input IDs/listeners remain intact.
- Layout creates #workspace-input-pane (contains original input-panel), #workspace-chart-pane (contains #chart-view), #workspace-results-pane (contains original #metrics/#point-results-panel/#state-table-panel/#process-steps), #workspace-drawer (hidden by default) inside .workspace-body. Root results panels currently below chart need reparenting by layout agent.
- Layout creates #workspace-state-tools just before #state-inputs for property pair and continuation actions, #workspace-actions beside mode/unit controls for history/undo/baseline actions, #workspace-context-actions above chart for calculators.
- Other modules use existing elements or wait for `psychro:layout` event and/or query containers. Root loads layout script first, so ready listener runs first.
- Compact state chain agent owns #workspace-state-chain inserted before #workspace-state-tools and hiding nonselected .state-card. Layout agent does NOT implement compact state chain. API selection keeps chain synchronized.
- Contextual calculators agent creates window.PsychroCalculators with open(id, {inputs,input_units,context}={}), close(), getEntries(), getSelectedId(); emits psychro:calculator-selected {id}, psychro:calculators-ready. Moves existing equations explorer into #workspace-drawer. Exposes this via extension in methodology.js. Favorites agent must NOT edit methodology.js.
- Mobile agent owns CSS and tabs applying .workspace-mobile-inputs / -chart / -results to .chart-workspace, and `psychro:mobile-view` event. Use panes above; preserve DOM and values.
- Unit-entry agent exposes window.PsychroUnitEntry.parse(text,property,system) -> {value,unitLabel,converted:boolean} or throws; decorate/rewrite number inputs to text when safe and integrate via CAPTURE input listener to normalize before app listener. Explain handoff needs to root.

Feature agent should give root concise integration notes and run node --check for JS. Add targeted pure-node tests when math/parsing semantics need coverage. Do not edit app.py/engine unless assigned. No deployment requested.
