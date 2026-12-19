---
inclusion: fileMatch
fileMatchPattern: "packages/domain/**/*.ts"
---

# Reglas del dominio (`packages/domain/`)

## Pureza funcional

- **Sin efectos secundarios.** No usar `Date.now()`, `Math.random()`, `fetch`, `process.env` ni ningún SDK de AWS. La hora siempre se recibe como parámetro.
- **Sin imports externos.** `packages/domain/` no depende de AWS, Express ni ninguna librería de I/O. Solo TypeScript puro.

## Reglas de alerta

- Los umbrales son **estrictos**: nivel `> umbral`, subida `> límite`. Cambiar `>` por `>=` rompe pruebas a propósito — no modificar sin análisis.
- Los umbrales son de referencia del prototipo (percentiles históricos), no aprobados por autoridad competente. No presentarlos como oficiales en mensajes ni en la UI.

## Series de datos

- Una serie evaluada es de **una sola fuente**: simulación o IDEAM, nunca mezcladas. Usar `selectSeries` para garantizar esto.
- Todo dato simulado lleva `source: 'simulation'`. Nunca mezclarlo con datos reales.

## Unidades y conversión

- La unidad interna es **centímetros**. Toda conversión ocurre en el adaptador de fuente (`packages/domain/src/sources/`), nunca dentro de las reglas.

## Estaciones

- El catálogo de estaciones vive exclusivamente en `packages/domain/src/stations.ts`: IDs, coordenadas y municipios. Es la fuente de verdad; no duplicar esta información en otros archivos.
- Las estaciones monitoreadas están sobre el **río Cauca** (Riofrío y Bugalagrande). No existe estación abierta del IDEAM sobre el río Tuluá.

## Adaptadores de fuente

- Los nombres de columnas del IDEAM viven únicamente en `packages/domain/src/sources/ideam.ts`. No referenciarlos en ningún otro archivo.
- Cada fuente externa se normaliza al tipo `Reading` antes de salir del adaptador.

## Tests

- Todo cambio de regla incluye su prueba Vitest en `packages/domain/` junto al archivo modificado.
- Actualizar el documento `requirements.md` del spec `motor-de-alertas` cuando cambie el comportamiento de una regla.
