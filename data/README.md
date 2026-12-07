# Location design-condition database

This versioned SQLite database contains **40 weather stations across 9 countries and 200 design conditions**. Thirty stations are in the United States. Every station contains cooling dry-bulb / mean coincident wet-bulb pairs at 0.4%, 1%, and 2% annual exceedance, plus heating dry-bulb temperatures at 99% and 99.6% annual exceedance.

The factual values were extracted from publicly distributed [EnergyPlus weather design-day files](https://energyplus.net/weather). Every source identifies its data as **ASHRAE 2009 Annual Design Conditions**. The exact DDY URL and SHA-256 of the downloaded source bytes are stored with each station in `locations.json` and the database. The source station names and condition names are retained so a value can be checked against its original file.

These are historical design conditions. They are not live weather, climate normals, forecasts, or the current edition of the ASHRAE climatic design tables. The DDYs do not specify the observation period for these design statistics, so `source.period` is `null`. A TMY3, CWEC, or IWEC suffix identifies the associated weather-file collection; it does not identify the observation period used for the separate design-condition tables.

## Meaning of the values

- Temperatures are stored in degrees Celsius. Elevation is in meters. Pressure is in pascals.
- `annual_exceedance_percent` is the percentage of annual hours during which the dry-bulb temperature is equaled or exceeded. A cooling 0.4% condition is hotter than its 1% and 2% counterparts. A heating 99.6% condition is colder than the 99% condition.
- Cooling wet-bulb temperatures are **mean coincident** values at the named cooling dry-bulb condition. They are not independent wet-bulb design extremes.
- Heating DDYs specify saturated air as a modeling assumption. This database intentionally sets heating `wet_bulb_c` and `humidity_type` to `null` because that assumption is not a measured coincident humidity statistic. Supply a separate moisture property before calculating a heating state.
- `pressure_pa` is standard atmospheric pressure calculated at the station elevation. `design_pressure_pa` records the pressure supplied in each original DDY. Neither is a current pressure observation.
- Airport design conditions describe the named station, not every location in a metropolitan area.

## Files and reproducibility

- `stations.json`: selected station identities and exact source URLs, taken from the [official EnergyPlus weather catalog](https://raw.githubusercontent.com/NREL/EnergyPlus/develop/weather/master.geojson).
- `locations.json`: reviewed factual snapshot with source provenance.
- `climate.sqlite3`: normalized tables `locations`, `design_conditions`, and `metadata`; opened read-only by the application.
- `../scripts/build_climate.py`: parser and offline database builder. It does not require third-party packages.

Rebuild the identical dataset without any external connection:

```sh
python3 scripts/build_climate.py
```

Deliberately refresh from the exact published URLs, then review and commit the snapshot differences:

```sh
python3 scripts/build_climate.py --refresh-source
```

The parser refuses a different source edition so a provider change cannot silently mix vintages under this dataset version. Local `<station-id>.ddy` files can also be parsed with `--source-dir PATH`. Source files are not fetched during application startup or calculation. The database therefore works on a read-only Vercel deployment without a database service, credentials, or network dependencies.

## Attribution

Source distribution: EnergyPlus weather data, U.S. Department of Energy and EnergyPlus contributors. Original design-condition attribution: ASHRAE, 2009 ASHRAE Handbook, Climatic Design Information. Individual URLs are in `stations.json`; the parsed snapshot preserves the source edition and source condition names.

The repository's MIT license covers its original software. It does not relicense ASHRAE publications, EnergyPlus, or other third-party source materials. This database contains selected factual numeric values with provenance; it does not reproduce the handbook or the original DDY text. Refer to the original providers for source-material terms and current design datasets.
