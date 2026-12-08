# Sharing calculations

The workspace Share button creates an editable calculation link or a clean website link. Both support copying, opening an email draft, and the device share sheet when available. Clipboard failures leave a selected link for manual copying.

Calculation links use `#share=<base64url UTF-8 JSON>` with a versioned envelope. The URL fragment contains inputs rather than a server-stored identifier. Opening the link restores the snapshot through `PsychroApp.applySnapshot` and recalculates with the normal APIs. A malformed or unsupported link displays a message and leaves the default workspace available.

The envelope includes the active tab and the current point/process snapshot: independent property pairs, labels, full-precision values, display units, selected state, atmosphere, flow, chart layers, process recipe, and unfinished process edits. Airflow, mixing airflow, and process field units are included. Session baselines, result caches, location-search context, URL query parameters, and credentials are omitted.

Equation links additionally include the selected calculator, active inputs and their units, output units/system, solve target, and ordered state-property pairs. Alternative input bases are inferred from the active input fields. Catalog-dependent validation runs before calculator values are replaced. Recipients who edit inputs or navigate while the equation catalog loads cancel the delayed equation restore.

Links have a 48,000-character encoded payload limit, nesting and type checks, and a version check. They include any entered air-state names, which the Share dialog explains. No link is sent until the user chooses an external sharing action.

Existing interactive chart export links remain available separately. Those open the chart and export viewer; the Share button opens an editable workspace.

Relevant checks: `node --test tests/test_sharing.cjs tests/test_share_controls.cjs tests/test_equation_sharing.cjs`.
