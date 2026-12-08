# Input, unit and calculation audit

## Implemented

- State inputs and state-result tables support independent units. Canonical request values remain in the selected SI/IP system, so mixed display units do not alter the API contract.
- Absolute temperature, temperature differences, pressure, elevation, dry-air mass, moisture ratios, density and specific volume retain their distinct conversion rules and mass bases.
- Equation calculators expose independent result units through the website and the REST/MCP `output_units` request field. Results retain native values and conversion metadata. Copy Results uses selected display units.
- Changing system units preserves active process recipes, selected input pairs, physical pressure and entered airflows. Pressure/elevation switching preserves the standard-atmosphere equivalent.
- Process steps expose temperature, RH, saturation effectiveness and moisture addition, with independent units and explicit application of batched edits. Pending or invalid edits prevent stale exports. Custom specified states remain available.
- Actual volume flows use the reference state's dry-air specific volume. Mixing converts each stream separately and accepts a closed stream if the total flow is positive.
- Removed arbitrary humidity-ratio and humidification limits. Physical saturation checks still apply. Fixed cold secondary-temperature bounds, inverse-enthalpy boundary roundoff, tiny-value normalization and SI/IP mass-flow-limit parity.
- Preserved drafts across unit and entering-state changes. Inactive process-editor inputs cannot block unrelated calculations.

## Verification

Final automated checks: 1,407 Python tests and 48 JavaScript tests passed. JavaScript syntax and `git diff --check` passed. Changes are local and have not been deployed.

Python tests exercise state reconstruction, energy and moisture balances, unit conversion, engine boundaries, REST/MCP parity, charts and exports. JavaScript tests exercise unit round trips, actual-flow balances, draft payloads, suffix parsing, and Add Step conversions.

Browser checks covered independently selected wet bulb in Celsius, RH as a fraction, pressure in Pa, result humidity in g/kg, SI/IP switching, process target conversion and application, blank process drafts followed by Custom mode, closed-stream mixing, equation output conversion, retained result units and copying selected units. Integration checking also caught duplicate feature scripts and an initialization failure caused by reading inputs while the layout had detached them from the document.

## Physical limits and conventions

Two known properties must independently and uniquely determine a state. Dew point plus humidity ratio is dependent at a fixed pressure. Some other values can be ambiguous; the solver rejects these rather than choosing an arbitrary branch. Supersaturated states and fog-producing mixtures remain outside this model.

Dry bulb remains limited to -80 to 80 degrees Celsius. Wet bulb and dew point can extend to -100 degrees Celsius. Pressure is 50 to 120 kPa and elevation is -500 to 5,500 m. The dry-air mass-flow ceiling is 1,000,000 kg/s, converted consistently for IP requests.

Enthalpy uses the PsychroLib SI reference in both display systems. The UI offers mixed field and result units; chart axes, shared charts, report exports, and general state/process API requests retain the selected SI/IP conventions. A coil is a specified leaving-state model, not a manufacturer performance or bypass-factor model.

## Primary references

- [PsychroLib source and ASHRAE equation references](https://psychrometrics.github.io/psychrolib/_modules/psychrolib.html)
- [PsychroLib API documentation](https://psychrometrics.github.io/psychrolib/api_docs.html)
- [NIST SI conversion factors](https://www.nist.gov/pml/special-publication-811/nist-guide-si-appendix-b-conversion-factors/nist-guide-si-appendix-b8)
