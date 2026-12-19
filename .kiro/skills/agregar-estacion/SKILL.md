---
name: agregar-estacion
description: Agrega una estación hidrológica nueva o una fuente de datos nueva (por ejemplo, CVC) a RiverDDoS. Úsala cuando pidan agregar una estación, un municipio o integrar otra fuente de nivel de agua.
---
# Agregar una estación o una fuente en RiverDDoS

## Estación nueva del IDEAM
1. Ejecuta `npm run probe-ideam` (acepta `-- --municipio=Tuluá`, `-- --zona=Cauca`) y copia de la tabla `codigoestacion`, `codigosensor`, nombre, municipio, latitud y longitud. Los nombres de columnas del IDEAM solo viven en `packages/domain/src/sources/ideam.ts`.
2. Confirma el orden del flujo: el Cauca corre hacia el norte, así que la estación con **menor latitud** va aguas arriba (`order` menor).
3. Agrega la estación a `STATIONS` en `packages/domain/src/stations.ts` (fuente de verdad de IDs, coordenadas y municipios) con `stationId`, `sensorId`, `municipio`, `notifyMunicipios`, `latitude`, `longitude`, `order` y `thresholds`. Los municipios nuevos se escriben tal cual en `municipio`/`notifyMunicipios`; no hay otro archivo de municipios.
4. Calcula los umbrales de referencia con `npm run compute-thresholds` (usa `tsx`). Lee el dataset `bdmn-sqnh` y escribe `docs/umbrales.json` y `docs/umbrales.md`. Copia a mano `vigilanciaCm`, `alertaCm` y `riseLimitCm` a `stations.ts`. **No son oficiales**: déjalo explícito en el comentario del umbral y marca como provisional si la cobertura es corta.
5. Actualiza los fixtures de contingencia con `npm run capture-fixtures`. No escribe nada si alguna estación no devuelve filas.
6. Ejecuta `npm test` y `npm run typecheck`. `ingest`, `evaluate`, la API (`GET /stations`), el simulador y el panel leen `STATIONS`, así que recogen la estación sin más cambios.
7. Si la estación no está sobre el río Cauca, no la agregues: el alcance del MVP es solo el río Cauca (no el río Tuluá).

## Fuente nueva (ejemplo: CVC)
1. Crea el adaptador en `packages/domain/src/sources/<fuente>.ts`. Debe ser puro, devolver `Reading[]` en **cm** y UTC, recibir la hora por parámetro y confinar allí los nombres de columnas de la fuente.
2. Amplía `DataSource` en `packages/domain/src/types.ts` con el valor propio de la fuente (hoy `'ideam' | 'simulation'`).
3. Prueba el adaptador junto al archivo (`<fuente>.test.ts`, Vitest) con una respuesta real guardada.
4. Registra el adaptador en `services/src/ingest/handler.ts`, junto al uso de `buildIdeamQuery` y `normalizeIdeamRows`.
5. Revisa `apps/web/src/series.ts` (`separateSeries`) y `services/src/api/handler.ts` si la fuente nueva debe tener prioridad o no mezclarse con otras. Los datos simulados (`source: 'simulation'`) nunca se mezclan con reales.
6. Documenta la frecuencia y el retraso de la fuente en `README.md` y en `.kiro/steering/product.md`, y agrega la atribución que exija su licencia.

## Verificación
- `npm test` y `npm run typecheck` pasan.
- La estación aparece en `GET /stations` y en el mapa del panel.
- No se afirma una cobertura ni una inmediatez que la fuente no tiene (los datos abiertos del IDEAM llegan con hasta ~24 h de retraso).
