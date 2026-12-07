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

| Tool | Purpose |
| --- | --- |
| `calculate_state` | Dry bulb plus one moisture property to all moist-air properties |
| `calculate_process` | Specified air states, signed loads and moisture balances |
| `simulate_process` | Sensible, cooling-coil, evaporative and isothermal humidification steps |
| `mix_air` | Two-stream dry-air mass, moisture and enthalpy balance |
| `list_presets` | Discover available scenario IDs and process modes |
| `get_preset` | Explicit default inputs for six common scenarios |
| `search_locations` | Search the sourced design-condition database |
| `get_location_conditions` | Station conditions, elevation, source and vintage |
| `get_equations` | Search formulas, variable definitions, calculator inputs and assumptions |
| `explain_parameter` | Chart reading help, units and linked equations |
| `calculate_equation` | Execute a documented equation with independently selected input units |
| `convert_equation_inputs` | Convert input values and limits between supported field units |
| `export_calculation` | SVG, PNG, PDF, PPTX, JSON and interactive chart exports |

Calculation tools return an image and URLs for an interactive chart, SVG, high-resolution PNG, PDF report, and PowerPoint slides. Set `include_image: false` for smaller text-only tool responses. Chart links encode validated inputs, so they work without saving a session or writing to a database. Shared URLs are public and contain the inputs.

## Features

- SI/Celsius and IP/Fahrenheit, with boundary conversion and concurrency-safe SI calculation internals.
- Pressure or elevation, dry-air mass flow, and up to 12 states.
- Relative humidity, wet bulb, dew point, humidity ratio, or enthalpy inputs.
- Six presets: cooling with reheat, heating, dehumidification, evaporative cooling, air mixing, and isothermal humidification.
- Interactive SVG charts with hover details, state selection, layers, zoom and pan.
- A single-point workspace and process tabs, with Fahrenheit/IP as the website default.
- SVG exports, 3x high-resolution PNGs, branded calculation reports and editable PowerPoint tables.
- Selectable chart reference layers and an optional BV logo, preserved in exports and shared links.
- Searchable equation calculators with variable definitions, units, substitutions and assumptions.
- A bundled, read-only SQLite database containing 40 stations and 200 historical design conditions across nine countries. No database subscription or credentials.
- Official BuildVision branding, a rotating Three.js mark, and reduced-motion handling.

## Calculation conventions

Relative humidity is **0-100 percent**. Humidity ratio is **kg water/kg dry air** or **lb water/lb dry air**, never g/kg or grains/lb on API input. Chart axes convert to g/kg (SI) or grains/lb (IP).

Pressure is kPa in SI and psi in IP. Elevation is m or ft. Dry-air mass flow is kg/s or lb/min. Heat loads are kW or Btu/h. Water rates are kg/h or lb/h. Positive heat adds energy to the air; negative heat removes it.

**Enthalpy uses PsychroLib's SI reference in both unit systems.** IP enthalpy is the SI enthalpy converted to Btu/lb, not the customary IP enthalpy reference. Keeping one physical reference preserves exact SI/IP conversion and consistent mixing balances. Every result reports this assumption.

PsychroLib is fixed to SI once at startup. Requests never change its global unit system. Impossible/supersaturated states, nonfinite values, ambiguous moisture inputs, and unsupported pressure/elevation ranges are rejected. The minimum humidity ratio follows PsychroLib's `1e-7` numerical floor.

Coils use specified leaving temperature/RH, not an apparatus-dew-point or bypass-factor performance model. Evaporative cooling assumes constant moist-air enthalpy and effectiveness relative to adiabatic saturation. Humidification is isothermal and needs external heat to hold temperature. Mixing is based on dry-air mass, not volume, and rejects fog-producing mixtures. Loads are air-stream enthalpy changes and exclude condensate liquid enthalpy. Sensible/latent separation uses entering humidity ratio. Equipment sizing, steam injection, heat recovery, pressure losses and transient processes are not modeled.

All outputs include assumptions and units. Specified-state and coil chart connections are illustrative. Solved sensible, humidification, evaporative and mixing paths follow their defined balances.

## Equation calculators

`get_equations` lists each calculator ID, required fields, defaults and units. Submit those fields to `calculate_equation` or `POST /api/equations/calculate`. Each field lists its allowed units. Supply `input_units` to select units independently, such as `{"dry_bulb":"°F","pressure":"Pa","humidity_ratio":"g/kg dry air"}`. Omitted entries retain the declared native unit. Use `convert_equation_inputs` or `POST /api/equations/convert-inputs` to convert values and their bounds. Every calculator uses the same server implementation for the website, REST and MCP. Unknown fields, missing inputs and nonfinite values are rejected.

Practical HVAC shortcuts such as `1.085 × CFM × ΔT` are labeled approximations with their assumed density and heat capacity. Use the actual-state airflow load calculator when pressure, temperature and moisture are known. Property formulas state their native unit basis explicitly. Selected inputs are converted before physical validation and calculation. Absolute-temperature and temperature-difference conversions use distinct rules. Website inputs recalculate automatically after edits.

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

