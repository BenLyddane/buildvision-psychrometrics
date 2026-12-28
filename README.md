# BuildVision Psychrometrics

Deterministic moist-air calculations, interactive psychrometric charts, and a public MCP endpoint. Powered by PsychroLib. No account, API key, LLM, or external weather call is needed to calculate.

**Website:** https://buildvisionpsychrometrics.com  
**MCP:** https://buildvisionpsychrometrics.com/mcp  
**API reference:** https://buildvisionpsychrometrics.com/docs

## Connect an AI client

Add the MCP URL as a remote Streamable HTTP server with no authentication.

```json
{
  "mcpServers": {
    "buildvision-psychrometrics": {
      "url": "https://buildvisionpsychrometrics.com/mcp"
    }
  }
}
```

Client configuration formats vary. The server implements the official MCP SDK's stateless Streamable HTTP transport. It supports initialization, tool discovery and calls, resources, prompts, JSON responses, structured results, and PNG image content.

### Calculation arguments

Use these examples as the `arguments` object for `tools/call`. For `calculate_state`, pass units alongside `state`. For process and mixing tools, put units in `request`. The top-level `include_image` flag works with both layouts.

| Tool | Example arguments |
| --- | --- |
| `calculate_state` | `{"state":{"dry_bulb":75,"relative_humidity":50},"units":"IP"}` |
| `calculate_process` | `{"request":{"units":"SI","states":[{"dry_bulb":25,"relative_humidity":50},{"dry_bulb":30,"relative_humidity":40}]}}` |
| `simulate_process` | `{"request":{"units":"SI","initial":{"dry_bulb":25,"relative_humidity":50},"steps":[{"kind":"sensible","target_dry_bulb":30}]},"include_image":false}` |

The server also accepts unwrapped calculation, equation and export fields. Supply each field once and use numeric values for measurements. Put `input_units`, `output_units` or `target_units` in the equation request as supported by that tool. For `export_calculation`, use the calculation's returned `inputs` as `request` to reproduce its units and conditions.

For a cooling design state from `get_location_conditions`, use `dry_bulb_c` and `wet_bulb_c` with the station's `elevation_m` in SI. If you supply station pressure instead of elevation, divide `pressure_pa` by 1,000 for kPa or 6,894.757293168 for psi. Heating design temperatures require a second air property.

Invalid or physically impossible requests return an MCP tool error even when HTTP succeeds. For failed MCP calls, the service may retain numeric inputs and calculation options for troubleshooting. See the [privacy notice](https://buildvisionpsychrometrics.com/privacy) and [operator guide](docs/mcp-usage-reporting.md).

### Available tools

| Tool | Purpose |
| --- | --- |
| `calculate_state` | Any two independent air properties to all moist-air properties |
| `calculate_process` | Specified air states, signed loads and moisture balances |
| `simulate_process` | Sensible, cooling-coil, evaporative, humidification and recovery-wheel steps |
| `mix_air` | Two-stream dry-air mass, moisture and enthalpy balance |
| `list_presets` | Discover available scenario IDs and process modes |
| `get_preset` | Explicit default inputs for eight common scenarios |
| `search_locations` | Search the sourced design-condition database |
| `get_location_conditions` | Station conditions, elevation, source and vintage |
| `get_equations` | Search formulas, variable definitions, calculator inputs and assumptions |
| `explain_parameter` | Chart reading help, units and linked equations |
| `calculate_equation` | Execute a documented equation with independently selected input units |
| `convert_equation_inputs` | Convert input values and limits between supported field units |
| `export_calculation` | SVG, PNG, PDF, PPTX, JSON and interactive chart exports |
| `export_equation` | Physical process-equation diagrams as SVG or PNG |

Calculation tools return an image and URLs for an interactive chart, SVG, high-resolution PNG, PDF report, and PowerPoint slides. Set `include_image: false` for smaller text-only tool responses. Chart links encode validated inputs, so they work without saving a session or writing to a database. Shared URLs are public and contain the inputs.

## Features

- SI/Celsius and IP/Fahrenheit, with boundary conversion and concurrency-safe SI calculation internals.
- Pressure or elevation, dry-air mass flow, and up to 12 states.
- Choose any two independent air properties from dry bulb, wet bulb, dew point, relative humidity, humidity ratio, enthalpy, specific volume, and moist-air density. Dependent, ambiguous, and impossible pairs return a clear error.
- Choose state input and result units independently, including Celsius, Fahrenheit, Kelvin, Rankine, RH fraction, g/kg, and grains/lb. Pressure, elevation and flow have their own unit choices. Unit changes preserve physical values; charts and exports use the selected SI/IP system.
- Edit modeled process steps, including leaving temperature/RH, evaporative effectiveness and moisture addition, then apply them together. Initial air properties remain editable and downstream states follow the model. Choose Custom to specify each state directly.
- All eight properties remain visible below the chart, with the two supplied values marked Given. Inputs and location design conditions recalculate automatically.
- Eight presets: cooling with reheat, heating, dehumidification, evaporative cooling, air mixing, isothermal humidification, dry sensible wheels, and enthalpy wheels.
- Interactive SVG charts with hover details, state selection, layers, zoom and pan.
- A single-point workspace and process tabs, with Fahrenheit/IP as the website default.
- SVG exports, 3x high-resolution PNGs, branded calculation reports and editable PowerPoint tables.
- Selectable chart reference layers and an optional BV logo, preserved in exports and shared links.
- Searchable equation calculators with selectable air-state property pairs, solve-for choices for common HVAC shortcuts, variable definitions, units, substitutions and assumptions.
- Physical process calculators include psychrometric charts and separate result cards for every air point. Heat transfer, moisture transfer, airflow and purge results are grouped separately. Process Results also retains a comparison table for all points.
- A bundled, read-only SQLite database containing 40 stations and 200 historical design conditions across nine countries. No database subscription or credentials.
- Official BuildVision branding, a rotating Three.js mark, and reduced-motion handling.

## Calculation conventions

Relative humidity is **0-100 percent**. Humidity ratio is **kg water/kg dry air** or **lb water/lb dry air**, never g/kg or grains/lb on API input. Chart axes convert to g/kg (SI) or grains/lb (IP).

Pressure is kPa in SI and psi in IP. Elevation is m or ft. Dry-air mass flow is kg/s or lb/min. Heat loads are kW or Btu/h. Water rates are kg/h or lb/h. Positive heat adds energy to the air; negative heat removes it.

**Enthalpy uses PsychroLib's SI reference in both unit systems.** IP enthalpy is the SI enthalpy converted to Btu/lb, not the customary IP enthalpy reference. Keeping one physical reference preserves exact SI/IP conversion and consistent mixing balances. Every result reports this assumption.

Put units and calculation inputs in the JSON body. The state, mixing and process APIs default to SI. Calculation POST routes reject repeated JSON keys and unexpected query parameters. Equation exports allow one `format` and one `scale` in the query.

PsychroLib is fixed to SI once at startup. Requests never change its global unit system. Impossible or supersaturated states, nonfinite values, ambiguous moisture inputs, and unsupported pressure or elevation ranges are rejected. Positive moisture below PsychroLib's minimum humidity ratio of `1e-7` kg/kg is rejected. An explicit zero uses that numerical floor only if the corresponding RH is within 0.01 percentage points of zero. At freezing, a supplied wet-bulb measurement selects the ice or liquid-water equation. Without a wet-bulb measurement the solver uses PsychroLib's inverse branch.

Coils use specified leaving temperature/RH, not an apparatus-dew-point or bypass-factor performance model. Evaporative cooling assumes constant moist-air enthalpy and effectiveness relative to adiabatic saturation. Humidification is isothermal and needs external heat to hold temperature. Mixing is based on dry-air mass, not volume, and rejects fog-producing mixtures. Loads are air-stream enthalpy changes and exclude condensate liquid enthalpy. Sensible/latent separation uses entering humidity ratio. Equipment sizing, steam injection, pressure losses and transient processes are not modeled.

All outputs include assumptions and units. Specified-state and coil chart connections are illustrative. Solved sensible, humidification, evaporative and mixing paths follow their defined balances.

## Heat-recovery wheels

Process calculations include equipment schematics with the calculated inlet and outlet states, transfer rates, and substituted equations. Recovery wheels show two counterflow airstreams around a circular rotor with all four conditions. Heating and cooling coils, evaporative media, humidifiers, and air mixing have their own process diagrams. Wheel efficiency controls offer separate sensible and latent operating effectiveness or a single total effectiveness for enthalpy wheels, and recalculate automatically.

The process workspace also includes interactive Three.js equipment cutaways and an accessible flow-diagram view. Mixing shows separate Stream A and Stream B branches converging into mixed air, with live dry-air shares and weighted enthalpy and humidity balances. Wheels show outside air (OA) to supply outlet (SA) above the rotor and return air (RA) to exhaust outlet (EA) below it. Live state cards and transfer directions follow the calculated conditions. Motion can be paused, respects reduced-motion preferences, and stops when the view is hidden or the calculation is stale. WebGL is optional; the flow diagram remains available without it.

REST results expose `process_diagrams` (streams, metrics, equations, and SVG), `process_diagram_svg`, `process_diagram_url`, and `process_diagram_png_url`. The workspace and shared charts display those same schematics. Wheel psychrometric charts also show both air paths: outside air to supply in purple, and return air to exhaust in dashed teal. Both streams share one pressure-specific chart, while the editable process remains the supply-air chain. PDF reports and PowerPoint exports include a dedicated page or slide for each process. MCP calculation tools include the process image alongside the psychrometric chart; `include_image: false` retains structured results without images. Use `export_calculation` with `visual: "process"` and `format: "svg"` or `"png"` for standalone equipment diagrams. Multi-step PNGs are capped at approximately 24 million pixels.

Process equation calculators also return diagrams. Set `diagram_units` to `"SI"` or `"IP"` to choose their display units without changing numerical results or independent input/output unit choices. `POST /api/equations/export?format=svg` (or `format=png&scale=3`) accepts the same validated calculator request. MCP clients can use `export_equation` to retrieve the corresponding diagram file.

Choose Dry Wheel or Enthalpy Wheel in Process, or use Wheel beside any calculated state to start or extend a supply-air process. Both entering streams accept any two independent air properties. The exhaust inlet and outlet are reported separately from the supply chain, including all eight properties and signed heat and vapor transfer. Wheel controls, unit changes, charts and exports retain the exhaust conditions.

The `dry-wheel` and `enthalpy-wheel` equation calculators let you choose the known point on each stream: outside air (OA) or supply outlet (SA), and return air (RA) or exhaust outlet (EA). Each selected point accepts two independent air properties and an actual airflow measured at that same point. The solver recovers the other two points using the selected effectiveness model and the purge balance. Units remain independent for every field. Use `wheel_points` with `supply` and `exhaust` selections in API requests; the calculator catalog lists the supported station values. Singular or nonphysical inverse cases are rejected. Actual airflow is converted to dry-air mass using the selected station specific volume. The process step instead accepts `exhaust_flow_ratio`, the exhaust/supply **dry-air mass ratio**, not a CFM ratio. A supplied process airflow determines transfer rates; without it, both outlet states still calculate.

For supply and exhaust dry-air mass rates `ms` and `me`, define `Cs = ms × (1.006 + 1.86 Ws)` and `Ce = me × (1.006 + 1.86 We)` in kW/K. Then `Ts,out = Ts,in + εs × min(Cs, Ce)/Cs × (Te,in − Ts,in)` and `Ws,out = Ws,in + εl × min(ms, me)/ms × (We,in − Ws,in)`. A dry wheel sets `εl = 0`. Exhaust humidity ratio and enthalpy are solved by conservation, and its dry bulb follows the common psychrometric enthalpy relation. Supply total heat is `ms × Δh`; vapor transfer is `ms × ΔW`. Moisture removed by a wheel is transferred to exhaust and is not condensate.

For an enthalpy wheel, choose **Total effectiveness** to enter one `total_effectiveness` value instead of `sensible_effectiveness` and `latent_effectiveness`. With `r = me/ms`, the model uses `hs,out = hs,in + εt × min(1,r) × (he,in − hs,in)`. Because total effectiveness alone does not determine the moisture transfer, this option assumes `εl = εt`, so `Ws,out = Ws,in + εt × min(1,r) × (We,in − Ws,in)`. Supply temperature follows from the resulting enthalpy and humidity ratio; exhaust enthalpy and moisture follow conservation. This is a one-value estimate of both outlet states, not independently specified sensible and latent performance. Inputs remain fractions from 0 to 1 and the two input modes cannot be combined. The total-effectiveness basis is minimum dry-air mass flow times inlet enthalpy difference. See the [ASHRAE air-to-air energy recovery reference](https://handbook.ashrae.org/handbooks/S24/SI/S24_Ch26/S24_Ch26_si.aspx) for the total-effectiveness definition; the equal-moisture-effectiveness assumption is specific to this calculator.

Effectiveness inputs describe operating conditions, not a manufacturer rating or wheel-speed curve. Supersaturated outlets are rejected. Condensation, frost, seal leakage, carryover, additional purge-sector exchange, motor heat and regeneration-driven desiccant performance are outside this ideal recovery model. See the [EnergyPlus heat-exchanger reference](https://bigladdersoftware.com/epx/docs/26-1/engineering-reference/heat-exchangers.html) for the sensible effectiveness framework.

```json
{"units":"SI","dry_air_mass_flow":1,"initial":{"dry_bulb":35,"relative_humidity":50},"steps":[{"kind":"wheel","wheel_type":"enthalpy","exhaust":{"dry_bulb":24,"relative_humidity":45},"sensible_effectiveness":0.75,"latent_effectiveness":0.65,"exhaust_flow_ratio":1}]}
```

## Equation calculators

`get_equations` lists each calculator ID, required fields, defaults and units. Submit those fields to `calculate_equation` or `POST /api/equations/calculate`. Each field lists its allowed units. Supply `input_units` to select units independently, such as `{"dry_bulb":"°F","pressure":"Pa","humidity_ratio":"g/kg dry air"}`. Omitted entries retain the declared native unit. Use `convert_equation_inputs` or `POST /api/equations/convert-inputs` to convert values and their bounds. Every calculator uses the same server implementation for the website, REST and MCP. Unknown fields, missing inputs and nonfinite values are rejected.

Calculators with `state_groups` accept exactly two independent fields from each group's `properties`, alongside the other documented inputs. Dry bulb is optional. The website provides two property selectors for each air state, and responses include `resolved_states` in the calculator's native unit system. Modeled processes still use their stated process parameters.

Common HVAC shortcuts expose `solve_for_options`. Supply `solve_for` and the input fields listed for that option to calculate heat or moisture rate, airflow, or the property difference. For example, `hvac-sensible-cfm` with `solve_for: "cfm"` accepts `heat_btuh` and `delta_temperature`. Include the same `solve_for` when converting its inputs. Omission retains the original calculation direction. Zero divisors and physically invalid results are rejected.

Practical HVAC shortcuts such as `1.085 × CFM × ΔT` are labeled approximations with their assumed density and heat capacity. Use the actual-state airflow load calculator when pressure, temperature and moisture are known. Property formulas state their native unit basis explicitly. Selected inputs are converted before physical validation and calculation. Absolute-temperature and temperature-difference conversions use distinct rules. Website inputs recalculate automatically after edits.

The Common tab also includes water heat (`500 × GPM × ΔT`), water tonnage (`GPM × ΔT / 24`), and liquid heat with supplied density and specific heat (`60 × ρ × cp × GPM × ΔT`). All three calculators can solve for any variable in their formula when the others are supplied, including density and specific heat for the liquid calculator. Defaults use 24 US GPM and a 10°F rise, which yield 120,000 Btu/h or 10 tons with the fixed 500 coefficient. The liquid calculator defaults to water properties of 8.33 lb/US gal and 1 Btu/(lb·°F). GPM means US gallons per minute, and the displayed formulas use Fahrenheit temperature differences. The fixed 500 coefficient assumes liquid water; use the fluid-properties calculator with appropriate density and specific heat for glycol mixtures. These are sensible heat estimates without a phase change. Water and liquid loads use leaving minus entering temperature, so positive values add heat to the liquid and negative values remove it.

Equation results list `native_value`, `native_unit`, allowed `units`, and `unit_conversions`. Supply `output_units` keyed by result name to choose output units through REST or MCP, or use each result's unit selector on the website. Changing a displayed result unit preserves the underlying calculation.

Website conversion calculators default to a different unit from the supplied input: Fahrenheit opens with Celsius results, and Celsius opens with Fahrenheit results. Conversion formulas and copied calculations follow the selected units. Result metadata identifies each conversion's source with `conversion_input` and alternate-unit copies with `equivalent_to`, so SI/IP presets preserve useful alternate representations without merging distinct physical results. Ordinary calculators use the selected unit system for their primary results. Equation inputs retain their entered precision, and small nonzero results remain visible.

## Location data

The snapshot contains factual values from official public EnergyPlus DDY files labeled **ASHRAE 2009 Annual Design Conditions**. These are historical design conditions, not current weather, forecasts, or the current ASHRAE edition. Cooling DB/mean coincident WB pairs cover 0.4%, 1%, and 2%; heating DB covers 99% and 99.6%. Heating humidity is deliberately unspecified.

Each station retains its exact source URL, SHA-256 and dataset vintage. See [data/README.md](data/README.md) for semantics and rebuilding. Refreshes are deliberate code/data changes, never background network calls.

## Run locally

Python 3.12-3.14:

```sh
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/uvicorn app:app --reload
```

Open http://localhost:8000. Tests:

```sh
.venv/bin/pip install pytest==9.2.0 pypdf==6.21.4
.venv/bin/pytest -q
```

Example REST request:

```sh
curl http://localhost:8000/api/simulate \
  -H 'Content-Type: application/json' \
  -d '{"units":"SI","dry_air_mass_flow":1,"initial":{"dry_bulb":35,"relative_humidity":50},"steps":[{"kind":"cooling_coil","target_dry_bulb":13,"relative_humidity":95},{"kind":"sensible","target_dry_bulb":22}]}'
```

## Deploy

Import this repository into Vercel with the FastAPI preset. `app.py` is the entrypoint. No secrets or external database provisioning are required. Disable Vercel deployment authentication for the public production endpoint. Optionally set `PUBLIC_BASE_URL` to the canonical HTTPS origin for generated links.

The SQLite file is bundled and opened read-only. Export bytes are generated in memory. Static assets are served through Vercel's CDN. Requests are limited to 64 KiB, calculation states/steps are bounded, image scaling is capped at 3x, and functions have a 30-second duration limit. Apply deployment-level rate limits and usage controls appropriate to public traffic; in-memory rate counters are not shared across serverless instances.

## Open source and attribution

Original software is [MIT licensed](LICENSE). Third-party packages retain their own licenses. PsychroLib and Three.js use MIT; Inter uses the SIL Open Font License. Weather-source material and BuildVision names and marks are not relicensed by the software license. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Built by [BuildVision](https://BuildVision.io). Contact [Ben@BuildVision.io](mailto:Ben@BuildVision.io).

