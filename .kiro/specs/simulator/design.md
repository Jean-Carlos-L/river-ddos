# Design Document

## Overview

El simulador agrega escenarios (series de lecturas con tiempo escalonado) al flujo que ya existe: `POST /simulate` → SQS → `evaluate` → bus → `notify` → Telegram. No cambia `evaluate` ni `notify`. Agrega lógica pura al dominio, una variante de petición en la Lambda `api` y una pantalla en el panel web.

## Hallazgos que condicionan el diseño

1. **Una lectura suelta no prueba la tendencia.** `applyTrendRule` devuelve `null` si la serie cubre menos de 2 h. `evaluate` solo usa las lecturas del mensaje recibido, no el historial de DynamoDB. Con `{ stationId, levelCm }` solo se prueba la regla de nivel.
2. **La serie del escenario debe viajar en un solo mensaje SQS.** Así `evaluate` la recibe completa y aplica nivel y tendencia juntos.
3. **`evaluate` descarta lecturas ya procesadas.** Si `max(timestamp) <= lastTimestamp` del estado previo, devuelve `duplicate`. Por eso el último `timestamp` del escenario es `now` (la hora de la petición) y los anteriores quedan hacia atrás. Dos escenarios lanzados con `now` creciente nunca se descartan entre sí.
4. **Solo se notifica cuando cambia el estado.** Repetir `alerta` con la estación ya en `alerta` no envía nada. La UI debe explicarlo (requisito 3.3).
5. **No hace falta reinicio.** Como `evaluate` no lee historial, un escenario no se contamina con ejecuciones anteriores. El estado simulado vuelve a `normal` con el escenario `recuperacion`.

## Architecture

```
Panel web ── POST /simulate {stationId, scenario} ──► API GW (throttling por ruta)
                                                        │
                                                   Lambda api
                                                   parseSimulationRequest (dominio)
                                                   buildScenario (dominio)
                                                        │ un mensaje SQS
                                                        ▼
                                              evaluate → outbox → bus → notify → Telegram "SIMULACIÓN …"
                                                        │
Panel web ◄── GET /stations (real y simulado separados) ┘
```

## Components

### D1. Dominio: `packages/domain/src/scenarios.ts`

Archivo nuevo, junto a `simulation.ts`. Puro, sin `Date.now()` ni `Math.random()`.

```ts
export type ScenarioId =
  | 'normal' | 'subida-rapida' | 'vigilancia-por-nivel' | 'alerta' | 'recuperacion';

export interface ScenarioDefinition {
  id: ScenarioId;
  /** Nombre corto para la UI, en español. */
  label: string;
  /** Una frase, sin jerga técnica. */
  description: string;
  expectedState: AlertState;
  /** Si el escenario debe aplicar la regla de tendencia. */
  expectsTrend: boolean;
}

export const SCENARIOS: readonly ScenarioDefinition[];

export type ScenarioError =
  | { code: 'unknown_scenario'; message: string }
  | { code: 'unknown_station'; message: string };

export type ScenarioResult =
  | { ok: true; scenario: ScenarioDefinition; readings: Reading[] }
  | { ok: false; error: ScenarioError };

export function buildScenario(id: string, stationId: string, now: number): ScenarioResult;
```

Forma de cada serie. Todas terminan en `now` y retroceden en pasos de 1 h. `t(k)` es `now - k h`.

| Escenario | Serie (de más antigua a más reciente) | Estado esperado |
|---|---|---|
| `normal` | 6 puntos planos en `round(vigilanciaCm * 0.6)` | `normal` |
| `subida-rapida` | 6 puntos (5 h de cobertura), de `base` a `base + riseLimitCm + 2`, con `base = round(vigilanciaCm * 0.6)`; el último punto debe ser `<= vigilanciaCm` | `vigilancia` por tendencia |
| `vigilancia-por-nivel` | 6 puntos planos en `vigilanciaCm + 1` (por debajo de `alertaCm`) | `vigilancia` |
| `alerta` | 6 puntos que suben hasta `alertaCm + 1` | `alerta` |
| `recuperacion` | 6 puntos planos en `round(vigilanciaCm * 0.6)` | `normal` |

Notas:
- `normal` y `recuperacion` generan la misma serie. Se mantienen separados porque la UI los presenta distinto y el estado previo condiciona si se notifica. Si el equipo prefiere uno solo, se elimina `recuperacion`.
- Los umbrales son estrictos (`>`), por eso `vigilanciaCm + 1` y `alertaCm + 1`.
- Verificación de `subida-rapida`: si `base + riseLimitCm + 2 > vigilanciaCm` la serie violaría 1.5. Con `base = 0.6 * vigilanciaCm` y los umbrales actuales (Río Frío: 209 / 220 / 10) da `125 → 137`, que cumple. Se valida por prueba de propiedades para todo el catálogo. Si alguna estación no cumple, la función devuelve un error tipificado en lugar de una serie inválida.
- Todo nivel se acota a `simulationLevelRange(stationId)`.
- `buildScenario` valida `stationId` con `getStation` y usa `STATIONS`, sin copiar datos de estaciones.

### D2. Lambda `api`: extensión de `POST /simulate`

El handler distingue dos formas de cuerpo:

| Cuerpo | Camino |
|---|---|
| `{ stationId, levelCm }` | `parseSimulationRequest` (sin cambios) → mensaje SQS con 1 lectura |
| `{ stationId, scenario }` | `buildScenario` → mensaje SQS con la serie |
| ambos o ninguno | 400 |

El mensaje SQS usa el tipo existente `EvaluationMessage`: `{ stationId, readings, source: 'simulation', ingestedAt: now }`. No requiere cambios en `evaluate`.

La decisión de qué camino usar (`scenario` vs `levelCm`) se implementa como función pura en el dominio, `parseSimulationBody(body, now)`, que envuelve las dos funciones anteriores y devuelve `{ ok: true, readings, scenario? } | { ok: false, error }`. Así el handler queda en orquestación pura (parsear JSON, llamar al dominio, enviar a SQS, responder).

Respuesta 202:

```json
{ "stationId": "2611700158", "scenario": "subida-rapida", "timestamp": 1800000000000,
  "readingsCount": 6, "source": "simulation" }
```

Para lectura manual, `scenario` es `null` y `readingsCount` es 1.

### D3. Estado para la UI

El endpoint de estado (`GET /stations`, tarea 4.3 de `alert-engine-gaps`) devuelve por estación:

```json
{ "stationId": "...", "real": { ... , "source": "ideam" } | null,
  "simulated": { "source": "simulation", "state": "...", "levelCm": 0, "lastTimestamp": 0, "updatedAt": 0 } | null }
```

Este spec no cambia el contrato. Solo exige que `simulated` incluya `lastTimestamp` para el sondeo del panel (requisito 3.2).

### D4. Panel web: `apps/web/src/simulator/`

Esta carpeta está vacía hoy (`apps/web` solo tiene `package.json`). Este spec asume que el esqueleto Vite + React existe o se crea en la tarea 6.1 de `alert-engine-gaps`. Si no existe, la tarea 4.1 de este spec lo crea con lo mínimo.

Componentes:

| Componente | Responsabilidad |
|---|---|
| `SimulatorPanel` | Contenedor: estación, escenarios, lectura manual, resultado |
| `ScenarioButtons` | Un botón por entrada de `SCENARIOS` (nombre y descripción) |
| `ManualLevelControl` | Control numérico con rango de `simulationLevelRange` |
| `ConfirmSendDialog` | Aviso de Telegram (4.3), foco atrapado, Escape cancela |
| `SimulationResult` | Estado esperado vs obtenido, mensajes de espera y error |
| `TelegramPreview` | `formatAlertMessage({ source: 'simulation', ... })` |
| `SimulationBanner` | Banner fijo (5.1). Compartido con el resto del panel |
| `useSimulation` | Hook: enviar, sondear `GET /stations` cada 2 s hasta 30 s, cancelar al desmontar |

Decisiones:
- **Importar del dominio.** El panel importa `SCENARIOS`, `simulationLevelRange`, `STATIONS` y `formatAlertMessage` desde `packages/domain`. Son funciones puras sin AWS, así que no rompe la regla "web consume solo la API". Evita duplicar textos de escenarios y de mensajes. Alternativa descartada: servir los escenarios por una ruta nueva (más latencia y una ruta más para limitar).
- **La URL de la API** viene de una variable de entorno de Vite (`VITE_API_URL`), sin valores fijos en el código.
- **Sondeo en lugar de WebSocket.** Un solo usuario de demostración, 15 llamadas como máximo. Un canal en tiempo real sería exceso.
- **Tiempo de espera local de 5 s** además del límite de API Gateway, para evitar el 429 por doble clic.
- **Estado simulado y real nunca comparten gráfica.** `SimulationResult` muestra solo el simulado, con etiqueta; la serie real vive en su propia vista.

### D5. Infraestructura

Sin recursos nuevos. Depende de la tarea 5.1 de `alert-engine-gaps` (throttling de `POST /simulate`, `grantSendMessages`). Se agrega CORS en la API HTTP para el origen de CloudFront si aún no está (verificar al implementar). Los valores de límite siguen definidos en `river-ddos-stack.ts`.

## Seguridad y riesgos

- **`/simulate` envía Telegram reales.** Mitigaciones: prefijo "SIMULACIÓN", límite de tasa, confirmación previa en la UI, y solo-cambio-de-estado. El endpoint sigue siendo público (no hay cuentas en el MVP). Alguien con la URL puede disparar mensajes con prefijo "SIMULACIÓN" a los suscriptores, hasta el límite de tasa. Mejora futura: clave de API compartida o ruta deshabilitable por variable en el stack. Queda como pregunta abierta.
- **Validación en el borde.** Se descartan `source`, `timestamp` y `readings` del cliente. `scenario` se valida contra la lista cerrada `SCENARIOS`.
- **Sin datos personales** en logs ni en la respuesta.

## Testing Strategy

| Nivel | Qué | Dónde |
|---|---|---|
| Propiedades (fast-check) | Para toda estación y `now`: serie ordenada, `source: 'simulation'`, último `timestamp = now`, niveles enteros en rango, `evaluateStation` da el estado esperado y `trendApplied` correcto | `packages/domain/src/scenarios.property.test.ts` |
| Unitarias | Errores tipificados, pureza, valores concretos de Río Frío | `packages/domain/src/scenarios.test.ts` |
| Handler `api` | Los dos caminos, 400 por ambigüedad, ignorar campos del cliente, un solo mensaje SQS | `services/src/api/handler.test.ts` |
| Integración | `subida-rapida` → evaluate → notify con "SIMULACIÓN", estado real intacto | `services/src/integration/simulation.test.ts` |
| UI | Banner, confirmación, botones deshabilitados, mensajes de error, vista previa | `apps/web/src/simulator/*.test.tsx` (Vitest + Testing Library) |

## Preguntas abiertas

1. ¿Se mantiene `recuperacion` como escenario aparte de `normal`? (D1)
2. ¿Se protege `/simulate` con clave de API o con un interruptor en el stack para el entorno público? (Seguridad)
3. ¿El esqueleto de `apps/web` lo crea la tarea 6.1 de `alert-engine-gaps` o este spec? (D4)
4. ¿La UI de pruebas usa Vitest + Testing Library? Hoy no hay dependencias en `apps/web/package.json`.
