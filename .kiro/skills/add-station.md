---
name: add-station
description: Adds a new hydrological station or a new data source (e.g. CVC) to RíoVigía. Use it when asked to add a station, a river, a municipality, or to integrate another water level source.
---
# Adding a station or a source

## New IDEAM station
1. Run `npm run probe-ideam` and copy from the table: `codigoestacion`, `codigosensor`, name, municipality, latitude and longitude.
2. Confirm flow direction: the Cauca runs northward; the station with the **lower latitude** goes upstream (`order: 1`).
3. Add the station in `packages/domain/src/stations.ts` with `notifyMunicipios`.
4. Calculate reference thresholds with `computeThresholds()` (`packages/domain/src/thresholds.ts`) from historical levels in cm (dataset `9fxi-fthb`, daily series). **These are not official**: state that explicitly.
5. If the municipality is new, add it to `packages/domain/src/municipios.ts`.
6. Update fixtures: `npm run capture-fixtures`.
7. `npm test` and `npm run typecheck`. The simulator and the panel pick up the station automatically (they read `STATIONS`).

## New source (example: CVC)
1. Create an adapter in `packages/domain/src/sources/<source>.ts` that implements `SourceAdapter` and returns `Reading[]` in **cm**, UTC, with its own `source` value (extend `DataSource` in `types.ts`).
2. Test the adapter with a saved real response.
3. Call the adapter from `services/src/ingest/handler.ts`.
4. Update `selectSeries` if the new source should have priority or must not be mixed with others.
5. Document the source's frequency and delay limitations in README and `product.md`.

## Verification
- Domain tests pass.
- The station appears in `GET /stations` and on the map.
- No coverage was claimed that the source does not have.
