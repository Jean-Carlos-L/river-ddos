# Design Document — Alert Engine Gaps

## Overview

Cierra las brechas del spec `alert-engine`. Se mantienen las reglas del workspace: dominio puro, handlers que solo orquestan, DynamoDB solo desde `services/src/common/repositories.ts`, un solo stack CDK.

## Decisiones

### D1. Alertas a otros municipios: `notify` expande el evento

Se evaluaron dos opciones.

| | Un evento por municipio (en `evaluate`) | `notify` expande (elegida) |
|---|---|---|
| `eventId` | Uno por municipio; el cambio de estado queda repartido en varios eventos | Uno por cambio de estado |
| Idempotencia | Clave `eventId` ya existente sirve, pero `evaluate` publica N veces y complica el outbox | Clave `eventId` + `chatId` |
| Lógica de municipios | Se filtra en `evaluate` | Vive en `notify` con el catálogo del dominio |
| Cambio de `notifyMunicipios` | Requiere reevaluar | Aplica en el siguiente evento |

Se elige que `notify` expanda. El evento sigue siendo un hecho único (la estación cambió de estado). La entrega es por destinatario, así que la idempotencia pasa de `eventId` a `eventId` + `chatId`. Esto permite reintentos parciales: si falla el envío al chat 7 de 10, el reintento solo envía a los pendientes.

Esta decisión es un supuesto a confirmar. Si se prefiere un evento por municipio, solo cambian los requisitos 3.1 y 3.2 y la tarea correspondiente.

Se añade a `packages/domain` una función pura `resolveRecipientMunicipios(station): Municipio[]` (deduplicada, incluye el municipio de la estación).

### D2. Outbox transaccional

Problema actual: `evaluate` escribe el estado y luego publica. Si la publicación falla, SQS reintenta, `evaluate` ve la lectura como duplicada y descarta, y el evento se pierde.

Solución: la transacción de cambio de estado escribe tres ítems.

```
TransactWriteItems
  1. Put   READING#<source>#<stationId>#<timestamp>   condition: attribute_not_exists  (dedupe)
  2. Update STATE#<source>#<stationId>                condition: state = :prev
  3. Put   OUTBOX#<eventId>  { payload, status: 'pending', createdAt }  condition: attribute_not_exists
```

Relay (función en el handler `evaluate`, sin nueva Lambda):
1. Tras la transacción, intenta publicar el evento y marca `status: 'published'` con condición `status = 'pending'`.
2. Respaldo: una invocación periódica de `evaluate` (EventBridge Scheduler, cada 5 min) llama a `repositories.listPendingOutbox()` y republica.
3. Si la lectura llega duplicada, `evaluate` no crea outbox, pero ejecuta el paso 1 para pendientes de esa estación.

Publicar puede ocurrir más de una vez (at-least-once). `notify` ya es idempotente por `eventId` + `chatId`.

DynamoDB Streams queda como alternativa. Se descarta por ahora porque agrega Lambda y permisos para un volumen bajo. No cambia el contrato del outbox.

Las lecturas simuladas usan claves con prefijo `simulation` y su propio outbox, igual que el estado.

### D3. POST /simulate

```
Cliente → API GW (throttling) → Lambda api → SQS evaluación
                                                  ↓
                                   evaluate → outbox → bus → notify → Telegram "SIMULACIÓN …"
```

- Validación en el dominio: `parseSimulationRequest(body, now)` pura; devuelve `Reading` con `source: 'simulation'` o un error tipificado.
- Rango válido de `levelCm`: definido en el dominio (0 a un máximo razonable por estación, por ejemplo 2× `alertaCm`).
- La Lambda `api` solo parsea JSON, llama al dominio, envía a SQS y responde.
- Límite de tasa: `throttlingRateLimit` y `throttlingBurstLimit` en la etapa/ruta de API GW HTTP, definidos en `river-ddos-stack.ts`. Valores iniciales conservadores (2 req/s, ráfaga 5) y configurables.
- Permisos: `queue.grantSendMessages(apiFn)`.
- Respuestas: 202, 400, 429 (API GW), 500.

### D4. Bot de Telegram

- Lambda Function URL, validación de `X-Telegram-Bot-Api-Secret-Token` con comparación en tiempo constante.
- Parser de comandos puro en dominio: `parseTelegramCommand(text)`.
- Suscripciones en DynamoDB por `repositories.ts`: `PK=SUB#<municipio>`, `SK=<chatId>`, más un índice o ítem inverso `CHAT#<chatId>` para `/cancelar`.
- Token y secreto desde SSM, con caché en memoria del contenedor.

### D5. Umbrales con percentiles

- `scripts/compute-thresholds.mjs` descarga el histórico con paginación de Socrata.
- Percentiles propuestos (a confirmar al ver los datos): `vigilanciaCm` = P90, `alertaCm` = P97, `riseLimitCm` = P95 de la subida en 24 h calculada igual que en producción (último menos más antiguo).
- La salida es un JSON y un `docs/umbrales.md`. Un paso manual los pasa a `stations.ts`.
- Mínimo de lecturas para umbral no provisional: 365 días de cobertura o 1000 lecturas, lo que se cumpla primero (ajustable).

### D6. Estación Río Frío

El equipo confirmó que la estación "RIO FRIO" (`2611700158`) está sobre el río Cauca. No cambia el alcance del producto. Se documenta en `stations.ts` (hecho) y se revisan README, UI y mensajes para no sugerir un río Frío distinto.

### D7. Fixtures y DynamoDB Local

- `capture-fixtures.mjs` reemplaza los fixtures y guarda `capturedAt`.
- DynamoDB Local con `docker run amazon/dynamodb-local` en CI mediante service container. La suite crea la tabla con la misma definición que el CDK (compartida en una constante o leída de la plantilla sintetizada para evitar divergencia).
- Variable `DYNAMODB_ENDPOINT` activa la suite; sin ella se omite (Req 9.3).

### D8. Nombre oficial `river-ddos`

Aplicado: paquetes `@river-ddos/*`, bus `river-ddos`, SSM `/river-ddos/…`, `Source: 'river-ddos'`, namespace `RiverDDoS`, `RiverDdosStack`, `infra/lib/river-ddos-stack.ts`, `infra/bin/river-ddos.ts`, steering y hook (antes `riovigia`). Cambiar los nombres físicos (tabla, colas, bus, funciones) reemplaza recursos en un stack ya desplegado, por lo que hay que respaldar datos y suscriptores antes de desplegar.

Pendiente: corregir en `alert-engine/design.md` la regla de tendencia.

### D9. Integración con Telegram

- `notify` ya lee el token de SSM (`/river-ddos/telegram-bot-token`, con caché por contenedor) y envía con `fetch` sin registrar URL ni errores con el token.
- `scripts/telegram-test.mjs` (`chat-id`, `send`) usa `BOT_TOKEN` desde el entorno.
- `docs/telegram-setup.md` documenta el procedimiento.
- Hasta que el bot (Req 5) esté implementado, las suscripciones se crean a mano con ítems `pk=MUNICIPALITY#<municipio>`, `sk=SUB#<chatId>`.
- Telegram entrega al instante, pero la frescura del dato la limita el IDEAM.

## Cambios por archivo

| Archivo | Cambio |
|---|---|
| `packages/domain/src/simulation.ts` | `parseSimulationRequest` + pruebas |
| `packages/domain/src/stations.ts` | `resolveRecipientMunicipios`; umbrales calculados |
| `packages/domain/src/telegram.ts` | `parseTelegramCommand` + pruebas |
| `services/src/common/repositories.ts` | outbox, suscripciones, idempotencia de envío |
| `services/src/api/` | handler de `/simulate` y estado separado real/simulado |
| `services/src/evaluate/` | transacción con outbox; relay |
| `services/src/notify/` | expansión por municipio; dedupe `eventId`+`chatId` |
| `services/src/telegram-bot/` | webhook real |
| `infra/lib/river-ddos-stack.ts` | throttling, scheduler del relay, permisos, SSM |
| `apps/web/src/` | banner de simulación y campos separados |
| `scripts/` | `compute-thresholds.mjs`, `capture-fixtures.mjs`, `telegram-test.mjs` |
| `docs/telegram-setup.md` | Guía de configuración y prueba |
| `.github/workflows/` | job con DynamoDB Local |

## Pruebas

- Unitarias (Vitest, junto al código): validación de simulación, parser de comandos, resolución de municipios.
- Propiedades (fast-check): `resolveRecipientMunicipios` sin duplicados e incluye el municipio de la estación; el parser nunca devuelve `source` distinto de `simulation`.
- Integración con DynamoDB Local: transacción con outbox, reintento tras fallo de publicación, dedupe `eventId`+`chatId`, aislamiento real/simulación.
- De punta a punta con servicios simulados: `/simulate` → mensaje "SIMULACIÓN".

## Riesgos

- `/simulate` dispara mensajes reales a suscriptores. El límite de tasa y el prefijo "SIMULACIÓN" son la mitigación. Considerar una clave de API como mejora futura (no hay cuentas de usuario en el MVP).
- Renombrar recursos físicos en un stack desplegado los reemplaza. Se requiere respaldo.
- Un token filtrado permite suplantar al bot. Revocar con @BotFather.
- Los percentiles dependen de la calidad de datos crudos no validados del IDEAM.
