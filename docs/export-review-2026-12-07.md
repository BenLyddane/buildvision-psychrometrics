# Export review, December 7, 2026

Reviewed the local implementation of chart SVG/PNG, process SVG/PNG, PDF reports, PowerPoint slides, JSON, interactive chart links, equation diagrams, and copied results. Existing workspace edits were retained.

## Corrections

- PDF and PowerPoint state tables now include all eight air properties. Specific volume and density retain four decimal places, and pressure retains three.
- Small nonzero report values remain visible. Process tables include added water and the dry-air mass flow used for each segment.
- PowerPoint state tables fit within the slide. Additional properties use a separate editable table slide. Maximum-length unbroken labels use three states per slide with taller rows. PDF spacing avoids an orphaned reference line.
- Diagram equation substitutions retain small property differences instead of displaying equal operands for a nonzero transfer.
- Long state names fit within diagram cards, with the full name retained in SVG metadata.
- Chart bounds include intermediate wheel core outlet points before purge mixing, preventing clipped exhaust paths.
- Shared-chart exports reject changed chart options during preparation. Equation PNG downloads are canceled when their inputs or view become stale.
- Copied values and tables use numerical data in the selected units instead of rounded screen text. Copy state follows the selected wheel return or exhaust point.
- Shared charts count every displayed air state, including wheel return and exhaust states.
- Both shared-chart entry points use matching current script and stylesheet versions.

## Verification

- Replayed all eight presets in SI and IP through REST JSON/SVG and MCP JSON, checking exact results and mass/energy identities.
- Checked total-effectiveness wheel purge and the remaining flow used by a downstream process.
- Rendered total-effectiveness wheels with purge and wheels without supplied airflow in SI and IP. Missing flows/rates remain explicitly unspecified.
- Exercised 140 export routes across 18 scenarios: a single point plus all eight presets in both unit systems. Checked response types, JSON reproduction, SVG validity, PNG dimensions, PDF content, PowerPoint XML, complete state properties, and slide bounds.
- Added regressions for report precision and completeness, diagram substitutions and bounds, browser export freshness, and clipboard state/precision selection.
- Inspected rendered PDF, PowerPoint, chart, and equipment-diagram examples, including purge wheels and long labels.
- Full regression suite: 2,587 Python tests and 291 JavaScript tests passed. Python reports one existing Starlette/httpx deprecation warning.
- After the final PowerPoint pagination adjustment, 140 affected export/report/MCP tests passed, including the new maximum-length label regression. The final presentation passed schema validation and rendered visual checks.

The review and fixes are local. No production deployment was performed.
