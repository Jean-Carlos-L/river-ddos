# Implementation Plan: project-completion

## Overview

El plan avanza de abajo hacia arriba: dominio y persistencia del historial, API, esqueleto y modelo del panel, componentes, infraestructura, scripts operativos, flujos de GitHub Actions y documentación. Lenguaje: TypeScript (Node.js 24) y scripts `.mjs`. Las tareas con `*` son pruebas opcionales.

## Tasks

- [x] 1. Dominio y persistencia del historial
  - [x] 1.1 Crear `packages/domain/src/history.ts` con `HISTORY_WINDOW_MS`, tipos y `buildReadingHistory(stationId, readings, now)`
    - Exportar desde el índice del dominio; sin `Date.now()`.
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.6_
  - [x] 1.2 Escribir la prueba de propiedades de `buildReadingHistory` en `history.property.test.ts`
    - **Property 1: Historial acotado, separado, ordenado y completo**
    - **Validates: Requirements 1.1, 1.2, 1.3, 1.4, 1.6**
  - [x] 1.3 Añadir en `services/src/common/repositories.ts` `buildSeriesKey`, `putReadings` (lotes de 25, reintento de `UnprocessedItems`, TTL de 7 días) y `queryReadings` (`Query` con `BETWEEN`, paginado)
    - _Requirements: 1.7, 1.8_
  - [x] 1.4 Pruebas unitarias de `repositories.ts` con cliente simulado: la consulta usa `QueryCommand` y no `Scan`, claves distintas por fuente, orden de las claves
    - _Requirements: 1.7, 1.8_
  - [x] 1.5 Ampliar `repositories.integration.test.ts` con `putReadings` y `queryReadings` contra DynamoDB Local: ventana, orden, idempotencia y separación `ideam`/`simulation`
    - _Requirements: 1.2, 1.3, 1.8_
  - [x] 1.6 Hacer que `evaluate` llame a `putReadings` antes de evaluar y actualizar sus pruebas
    - _Requirements: 1.1, 1.2_

- [x] 2. API: historial e interruptor de simulación
  - [x] 2.1 Implementar `GET /stations/{stationId}/readings` en `services/src/api/handler.ts`: 404 en español sin consulta si la estación no existe, 200 con `buildReadingHistory`, 500 genérico ante error
    - _Requirements: 1.1, 1.2, 1.5, 1.6_
  - [x] 2.2 Añadir `simulationEnabled` a la respuesta de `GET /stations` y rechazar `POST /simulate` con 404 cuando `SIMULATE_ENABLED` no sea `true`, registrando el rechazo sin datos personales
    - _Requirements: 14.1, 14.3, 14.5, 14.6_
  - [x] 2.3 Pruebas del handler `api`: estación desconocida sin llamadas al repositorio, forma de la respuesta, interruptor apagado y encendido, log sin cuerpo ni identificadores
    - _Requirements: 1.5, 14.1, 14.3, 14.5, 14.6_

- [x] 3. Checkpoint: dominio, repositorio y API
  - Ejecutar `npm test` y `npm run typecheck`; consultar al usuario si surgen dudas.

- [x] 4. Esqueleto del panel y modelo puro
  - [x] 4.1 Completar `apps/web`: dependencias (React, Vite, Leaflet, react-leaflet, Recharts, Vitest, Testing Library), `vite.config.ts` con `VITE_API_URL`, `config.ts` que lee `/config.json` en producción, `lang="es-CO"` en `index.html` y scripts `build` y `typecheck`
    - Reutilizar `api.ts`, `series.ts`, `texts.ts` y `Notices.tsx` existentes.
    - _Requirements: 6.4, 8.3_
  - [x] 4.2 Crear `model/markers.ts` con `toMarkerViews`
    - _Requirements: 2.1, 2.2, 2.3, 2.5, 2.8_
  - [x] 4.3 Escribir la prueba de propiedades de `toMarkerViews`
    - **Property 2: Marcadores fieles al catálogo y al estado**
    - **Validates: Requirements 2.1, 2.2, 2.3, 2.5, 2.8**
  - [x] 4.4 Crear `model/chartData.ts` con `toChartSeries` y `toTableRows`
    - _Requirements: 3.3, 3.4, 3.8_
  - [x] 4.5 Escribir la prueba de propiedades de series y tabla
    - **Property 3: Series independientes y tabla equivalente**
    - **Validates: Requirements 3.3, 3.8**
  - [x] 4.6 Crear `model/time.ts` con `formatColombiaTime`
    - _Requirements: 3.9_
  - [x] 4.7 Escribir la prueba de propiedades de la hora local
    - **Property 4: Hora local de Colombia**
    - **Validates: Requirements 3.9**
  - [x] 4.8 Crear `model/freshness.ts` con `freshnessNotice` y `displayState`
    - _Requirements: 4.2, 4.3_
  - [x] 4.9 Escribir la prueba de propiedades de frescura
    - **Property 5: Frescura visible y estado vigente**
    - **Validates: Requirements 4.2, 4.3**
  - [x] 4.10 Crear `model/refresh.ts` con `refreshReducer`
    - _Requirements: 5.2, 5.4, 5.5_
  - [x] 4.11 Escribir la prueba de propiedades del reductor
    - **Property 6: Una falla periódica conserva los datos**
    - **Validates: Requirements 5.5**

- [x] 5. Componentes y hooks del panel
  - [x] 5.1 Implementar `useStations` (consulta cada 10 minutos, `AbortController`, cancelación al desmontar) y `useReadings(stationId)`
    - _Requirements: 3.1, 5.3, 5.6_
  - [x] 5.2 Implementar `LoadingState`, `ErrorState` con "Reintentar" y regiones `aria-live`
    - _Requirements: 3.5, 3.6, 5.1, 5.2, 6.5_
  - [x] 5.3 Implementar `StationMap` con marcadores enfocables, etiqueta de texto, ventana con nombre, municipio, nivel, estado y Frescura, y atribuciones del mapa base y del IDEAM
    - _Requirements: 2.1, 2.4, 2.5, 2.6, 2.7_
  - [x] 5.4 Implementar `StationList` y `FreshnessBadge` con hora de la última lectura, avisos de `stale` y `unavailable` y hora de la última consulta exitosa
    - _Requirements: 4.1, 4.2, 4.3, 5.4, 6.2_
  - [x] 5.5 Implementar `TrendChart` con líneas de umbral rotuladas, serie simulada etiquetada "SIMULACIÓN", mensaje "Sin lecturas en las últimas 48 horas" y `ReadingsTable`
    - _Requirements: 3.1, 3.2, 3.4, 3.7, 3.8, 3.9_
  - [x] 5.6 Integrar en `App.tsx`: avisos permanentes de retraso de 24 horas, de umbrales de referencia y de no reemplazo de avisos oficiales; atribución del IDEAM con CC BY-SA 4.0; ocultar controles de simulación cuando `simulationEnabled` sea `false`; separar dato real y simulado en todos los estados
    - _Requirements: 4.4, 4.5, 4.6, 5.7, 14.4_
  - [x] 5.7 Estilos en `styles.css`: diseño desde 360 px sin desplazamiento horizontal, foco visible y contraste mínimo 4.5:1
    - _Requirements: 6.1, 6.3, 6.6_
  - [x] 5.8 Pruebas de componentes con Testing Library: carga, error y reintento, popup, avisos, atribución, `aria-live`, `lang`, temporizador de 10 minutos con reloj falso, cancelación al desmontar, controles ocultos
    - _Requirements: 2.4, 3.5, 3.6, 4.4, 4.5, 4.6, 5.1, 5.3, 5.6, 6.4, 6.5, 14.4_
  - [x] 5.9 Prueba que escanea los textos de la interfaz y falla ante "en vivo" o "tiempo real" sin negación, y prueba de contraste de los tokens de color
    - _Requirements: 4.7, 6.3_

- [x] 6. Checkpoint: panel
  - Ejecutar `npm test`, `npm run typecheck` y `npm run build:web`; consultar al usuario si surgen dudas.

- [x] 7. Infraestructura del panel y de la API
  - [x] 7.1 Crear en `river-ddos-stack.ts` el Bucket del Panel, la Distribución con OAC, redirección a HTTPS, objeto raíz, respuestas de error a `index.html` con 200 y la política de encabezados con HSTS, `nosniff`, `Referrer-Policy` y CSP
    - Resolver el ciclo CORS/CSP con el comodín de `execute-api` (decisión D6).
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.9, 7.10_
  - [x] 7.2 Añadir los `BucketDeployment` del build y de `config.json`, la invalidación de `/*`, las cabeceras de caché por tipo de archivo y el error con la instrucción `npm run build:web` si falta el build
    - _Requirements: 8.1, 8.2, 8.4, 8.6_
  - [x] 7.3 Añadir CORS de la API para el origen de la Distribución y `http://localhost:5173`, la ruta `GET /stations/{stationId}/readings` con límite de tasa propio y las salidas `PanelUrl`, `PanelBucketName`, `DistributionId` y `ApiUrl`
    - _Requirements: 1.9, 1.10, 7.7, 7.8_
  - [x] 7.4 Añadir la variable `SIMULATE_ENABLED` a `api` desde el contexto `simulateEnabled` con valor por defecto `false`, y permiso de lectura de la serie para `api`
    - _Requirements: 14.1, 14.2, 14.3_
  - [x] 7.5 Cambiar `npm run deploy` para construir el panel primero y corregir la descripción "RíoVigía" en `infra/bin/river-ddos.ts`
    - _Requirements: 8.5, 15.8_
  - [x] 7.6 Pruebas de plantilla (`Template.fromStack`) del bucket, la Distribución, los encabezados, el CORS, el throttling, las salidas, `SIMULATE_ENABLED` y la ausencia de políticas inline amplias
    - _Requirements: 1.9, 1.10, 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 7.8, 7.9, 7.10, 8.1, 8.2, 8.4, 8.6, 14.2_

- [x] 8. Observabilidad operativa
  - [x] 8.1 Crear el Tópico de Alertas Operativas con cifrado en reposo y la suscripción opcional por el contexto `alertEmail`
    - _Requirements: 11.1, 11.2, 11.9_
  - [x] 8.2 Crear las alarmas de DLQ, errores de cada Lambda (2 de 2 períodos de 5 minutos), `NotificationFailed` y la acción sobre la alarma de antigüedad del outbox, todas con `NOT_BREACHING`
    - Depende de `alert-engine-gaps` 5.2; si la alarma del outbox no existe, esta tarea debe crearla o fallar con un mensaje claro.
    - _Requirements: 11.3, 11.4, 11.5, 11.6, 11.7_
  - [x] 8.3 Crear el tablero de CloudWatch con profundidad de colas, errores de Lambdas y `StateChanged`
    - _Requirements: 11.8_
  - [x] 8.4 Pruebas de plantilla de tópico, suscripción con y sin `alertEmail`, alarmas, `treatMissingData`, tablero y descripciones sin identificadores de chat ni tokens
    - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 11.7, 11.8, 11.9_

- [x] 9. Scripts operativos
  - [x] 9.1 Crear `scripts/lib/outputs.mjs` y `scripts/lib/redact.mjs`
    - _Requirements: 12.7, 12.9, 13.2, 13.5_
  - [x] 9.2 Escribir la prueba de propiedades de `redact`
    - **Property 8: Ocultación de secretos**
    - **Validates: Requirements 12.9, 13.5**
  - [x] 9.3 Crear `scripts/smoke-test.mjs` con `runChecks`, tiempo de espera de 10 segundos, código de salida distinto de cero ante fallo y sin llamadas a `POST /simulate`
    - _Requirements: 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7, 12.8, 12.9_
  - [x] 9.4 Escribir la prueba de propiedades de la verificación de estaciones
    - **Property 7: Verificación de la lista de estaciones**
    - **Validates: Requirements 12.2**
  - [x] 9.5 Pruebas de ejemplo de la Prueba de Humo con `fetch` simulado: panel, historial, webhook 401 o 403, ausencia de `POST /simulate`, salida distinta de cero y tiempo de espera
    - _Requirements: 12.1, 12.3, 12.4, 12.5, 12.6, 12.8_
  - [x] 9.6 Crear `scripts/set-webhook.mjs`: lectura de SSM, `setWebhook`, `getWebhookInfo`, comparación de URL, sin argumentos de secretos y con error sin secretos
    - _Requirements: 13.1, 13.2, 13.3, 13.4, 13.5, 13.6, 13.7_
  - [x] 9.7 Pruebas del Script de Webhook con SSM y `fetch` simulados, incluida la idempotencia y el rechazo de Telegram
    - _Requirements: 13.3, 13.4, 13.5, 13.7_
  - [x] 9.8 Crear `scripts/probe-ideam.mjs` y registrar en `package.json` los scripts `probe-ideam`, `capture-fixtures`, `smoke`, `set-webhook` y `compute-thresholds`
    - _Requirements: 15.1_

- [x] 10. Checkpoint: infraestructura y scripts
  - Ejecutar `npm test`, `npm run typecheck`, `npm run build:web` y `npm run synth`; consultar al usuario si surgen dudas.

- [x] 11. Flujos de GitHub Actions
  - [x] 11.1 Ampliar `.github/workflows/ci.yml` con `build:web`, `synth`, `concurrency` con cancelación, `permissions: contents: read` y acciones fijadas
    - Crear el archivo si no existe, con typecheck, pruebas y el job de DynamoDB Local de `alert-engine-gaps` 7.3.
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.6_
  - [x] 11.2 Crear `.github/workflows/deploy.yml` con `workflow_dispatch`, entorno `production`, OIDC, concurrencia sin cancelación, permisos mínimos, verificación, despliegue, Prueba de Humo y resumen
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7_
  - [x] 11.3 Escribir `docs/oidc-despliegue.md` con la política de confianza y los permisos mínimos del rol
    - _Requirements: 10.8_
  - [x] 11.4 Prueba estática de los YAML: permisos, concurrencia, OIDC, entorno y versiones fijadas
    - _Requirements: 9.4, 9.5, 9.6, 10.2, 10.3, 10.6, 10.7_

- [x] 12. Coherencia del repositorio y documentación
  - [x] 12.1 Corregir `.gitignore` para excluir solo `node_modules/`, `dist/`, `cdk.out/` y `.env*`, y confirmar con `git check-ignore` que `.kiro/` queda versionado
    - _Requirements: 15.4, 15.5_
  - [x] 12.2 Renombrar `.kiro/skills/add-station.md` a la skill `agregar-estacion`, usar "RiverDDoS" y alinear sus pasos con los scripts y archivos existentes
    - _Requirements: 15.2, 15.3_
  - [x] 12.3 Eliminar referencias a "RíoVigía" y `riovigia` fuera de `docs/despliegue-renombrado.md`
    - _Requirements: 15.8_
  - [x] 12.4 Escribir `README.md` con el posicionamiento canónico, la atribución del IDEAM y todos los comandos de `package.json`
    - _Requirements: 15.7_
  - [x] 12.5 Escribir `docs/operacion.md` con puesta en marcha, interruptor de simulación, atención de alarmas y reenvío de DLQ, reversión, rotación de secretos, costos, apagado del scheduler y limitaciones del producto
    - _Requirements: 16.1, 16.2, 16.3, 16.4, 16.5, 16.6, 16.7, 16.8_
  - [x] 12.6 Prueba del repositorio: sin secretos ni identificadores de chat, sin nombre anterior, comandos de `package.json` presentes en el README, encabezados de `operacion.md`
    - _Requirements: 15.6, 15.7, 15.8, 16.1_

- [x] 13. Checkpoint final
  - Ejecutar `npm test`, `npm run typecheck`, `npm run build:web` y `npm run synth`; consultar al usuario si surgen dudas.

## Notes

- Las tareas marcadas con `*` son opcionales y pueden omitirse en un MVP rápido.
- Cada prueba de propiedades referencia su propiedad del diseño y usa fast-check con al menos 100 iteraciones.
- Los requisitos 2.7, 6.1 y 6.6 (teclado y diseño adaptable) se verifican a mano; no tienen prueba automática.
- Las tareas 8.2 y 11.1 dependen de entregas de `alert-engine-gaps` (5.2 y 7.3).

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.3", "4.1", "7.1", "8.1", "9.1", "12.1", "12.2", "12.3"] },
    { "id": 1, "tasks": ["1.2", "1.4", "1.5", "1.6", "2.1", "2.2", "4.2", "4.4", "4.6", "4.8", "4.10", "7.2", "7.3", "7.4", "7.5", "8.2", "8.3", "9.2", "9.3", "9.6", "9.8", "11.1"] },
    { "id": 2, "tasks": ["2.3", "4.3", "4.5", "4.7", "4.9", "4.11", "5.1", "5.2", "7.6", "8.4", "9.4", "9.5", "9.7", "11.2"] },
    { "id": 3, "tasks": ["3", "5.3", "5.4", "5.5", "11.3", "11.4", "12.4", "12.5"] },
    { "id": 4, "tasks": ["5.6", "5.7", "12.6"] },
    { "id": 5, "tasks": ["5.8", "5.9", "6", "10"] },
    { "id": 6, "tasks": ["13"] }
  ]
}
```
