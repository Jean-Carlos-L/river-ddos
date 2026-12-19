# Requirements Document

## Introduction

Este spec cierra las brechas entre la implementación actual del motor de alertas y el spec `alert-engine`. Cubre funcionalidad faltante (`POST /simulate`, bot de Telegram, alertas a municipios vecinos), un riesgo de pérdida de eventos en `evaluate`, datos provisionales (umbrales, fixtures, estación Río Frío) y verificaciones pendientes (DynamoDB Local, aislamiento de simulación de punta a punta). Registra el nombre oficial `river-ddos` (renombrado desde `riovigia`), la confirmación de que la estación Río Frío está sobre el río Cauca y la integración de notificaciones por Telegram.

> Instituto de Hidrología, Meteorología y Estudios Ambientales (IDEAM), datos abiertos en datos.gov.co, licencia CC BY-SA 4.0. Datos crudos, no validados.

## Glossary

| Término | Definición |
|---|---|
| **Outbox** | Registro en DynamoDB, escrito en la misma transacción que el cambio de estado, de los eventos pendientes de publicar en el bus. |
| **Relay** | Proceso que lee eventos pendientes del outbox, los publica en el bus `river-ddos` y los marca como publicados. |
| **Municipio de estación** | Campo `municipio` de la estación en `stations.ts`. |
| **notifyMunicipios** | Lista de municipios cuyos suscriptores reciben alertas de una estación. |
| **Placeholder** | Handler que hoy responde HTTP 501. |

Los demás términos son los del spec `alert-engine`.

---

## Requirements

### Requirement 1: Endpoint POST /simulate

**User Story:** Como demostrador, quiero inyectar una lectura simulada desde la API para activar el pipeline completo sin afectar datos reales.

#### Acceptance Criteria

1.1 WHEN `POST /simulate` recibe un `stationId` del catálogo y un `levelCm` numérico válido, THE Lambda `api` SHALL construir un `Reading` con `source: 'simulation'` y publicarlo en la cola SQS de evaluación.

1.2 WHEN el cuerpo es inválido (JSON mal formado, estación desconocida, `levelCm` no finito o fuera de rango), THE Lambda `api` SHALL responder HTTP 400 con un mensaje en español y no publicar nada en SQS.

1.3 THE Lambda `api` SHALL derivar el `timestamp` del `Reading` desde la hora de la petición o un valor validado, y nunca aceptar un campo `source` del cliente.

1.4 WHEN el endpoint recibe más peticiones que el límite de tasa configurado en API Gateway, THE sistema SHALL responder HTTP 429.

1.5 WHEN la publicación en SQS tiene éxito, THE Lambda `api` SHALL responder HTTP 202 con el `stationId`, el `timestamp` y `source: 'simulation'`.

1.6 THE Lambda `api` SHALL registrar cada llamada con Powertools Logger sin datos personales.

1.7 THE ruta `POST /simulate` SHALL tener el límite de tasa declarado en `infra/lib/river-ddos-stack.ts` y la Lambda SHALL recibir solo `grantSendMessages` sobre la cola de evaluación.

### Requirement 2: Aislamiento de la simulación de punta a punta

**User Story:** Como suscriptor, quiero tener la certeza de que una simulación nunca se confunde con un dato real.

#### Acceptance Criteria

2.1 WHEN se llama a `POST /simulate` y el pipeline completo procesa la lectura, THE sistema SHALL guardar el estado en el ítem de simulación y dejar intacto el ítem de estado real de la estación.

2.2 WHEN la simulación cambia el estado, THE evento `StationStateChanged` SHALL llevar `source: 'simulation'` y el mensaje de Telegram SHALL empezar con "SIMULACIÓN".

2.3 THE endpoint de estado de la API SHALL devolver el estado real y el estado simulado en campos separados, cada uno con su `source`.

2.4 THE panel web SHALL mostrar un banner visible cuando muestre datos simulados y no SHALL mezclarlos con datos reales en la misma serie o indicador.

2.5 THE prueba de integración SHALL ejecutar `POST /simulate` → SQS → `evaluate` → bus → `notify` y verificar 2.1 y 2.2.

### Requirement 3: Alertas a municipios de notifyMunicipios

**User Story:** Como residente de Tuluá, Andalucía o San Pedro, quiero recibir las alertas de las estaciones que afectan mi municipio.

#### Acceptance Criteria

3.1 WHEN `notify` procesa un evento `StationStateChanged`, THE Lambda `notify` SHALL resolver la lista `notifyMunicipios` de la estación desde `stations.ts` y enviar el mensaje a los suscriptores de cada municipio de la lista.

3.2 THE evento SHALL seguir llevando un único `eventId` por cambio de estado, sin duplicarse por municipio.

3.3 THE Lambda `notify` SHALL garantizar el envío único por la combinación `eventId` + `chatId`, con una escritura condicional en DynamoDB hecha antes del envío.

3.4 IF un `chatId` está suscrito a más de un municipio de la lista, THEN THE sistema SHALL enviarle un solo mensaje por evento.

3.5 WHEN SQS reintenta un mensaje de `notify`, THE sistema SHALL omitir los `chatId` ya notificados y enviar solo a los pendientes.

3.6 IF el evento menciona una estación que no está en el catálogo, THEN THE Lambda `notify` SHALL registrar el error y enviar el mensaje a la DLQ sin notificar a nadie.

3.7 THE mensaje SHALL indicar el nombre de la estación y su ubicación en el río Cauca para que residentes de otros municipios entiendan el origen de la alerta.

### Requirement 4: Publicación confiable de eventos (outbox)

**User Story:** Como operador, quiero que ningún cambio de estado quede sin notificar aunque falle la publicación en el bus.

#### Acceptance Criteria

4.1 WHEN `evaluate` cambia el estado de una estación, THE sistema SHALL escribir el nuevo estado, la marca de lectura procesada y el registro de outbox en una sola `TransactWriteItems` condicionada al estado previo.

4.2 WHEN el Relay lee un registro pendiente, THE sistema SHALL publicarlo en el bus `river-ddos` con el mismo `eventId` y marcarlo como publicado con una escritura condicional.

4.3 IF la publicación falla, THEN THE registro SHALL permanecer pendiente y el Relay SHALL reintentarlo.

4.4 WHEN `evaluate` recibe de nuevo una lectura ya procesada, THE sistema SHALL descartarla sin duplicar el registro de outbox.

4.5 THE Relay SHALL ejecutarse tras cada ejecución de `evaluate` que cree un registro y, como respaldo, de forma periódica mediante EventBridge Scheduler, o por DynamoDB Streams si el diseño lo justifica.

4.6 THE repositorio del outbox SHALL vivir en `services/src/common/repositories.ts`.

4.7 WHEN un registro pendiente supera un umbral de antigüedad configurable, THE sistema SHALL emitir una métrica de Powertools para alarma.

### Requirement 5: Bot de Telegram

**User Story:** Como residente, quiero suscribirme y cancelar mi suscripción por Telegram.

#### Acceptance Criteria

5.1 WHEN llega un POST al webhook sin el secreto correcto en el encabezado `X-Telegram-Bot-Api-Secret-Token`, THE Lambda `telegram-bot` SHALL responder 401 y no procesar el mensaje.

5.2 WHEN llega `/suscribir <municipio>` con un municipio de la lista soportada, THE sistema SHALL registrar la suscripción de forma idempotente y confirmar en español.

5.3 WHEN el municipio no es válido o falta, THE sistema SHALL responder con la lista de municipios soportados.

5.4 WHEN llega `/cancelar`, THE sistema SHALL eliminar las suscripciones del `chatId` y confirmar.

5.5 THE bot SHALL incluir en su mensaje inicial o de ayuda el aviso de que no es tiempo real, que los umbrales no son oficiales y que no reemplaza avisos oficiales.

5.6 THE token y el secreto SHALL leerse de SSM `SecureString` bajo `/river-ddos/…` y no aparecer en logs.

5.7 THE logs SHALL no contener `chatId` ni texto de mensajes de usuarios.

### Requirement 6: Umbrales de referencia con percentiles históricos

**User Story:** Como mantenedor, quiero que los umbrales salgan de datos históricos para que las alertas sean coherentes con cada estación.

#### Acceptance Criteria

6.1 THE repositorio SHALL incluir un script en `scripts/` que descargue el histórico de cada estación y calcule los percentiles que definen `vigilanciaCm`, `alertaCm` y `riseLimitCm`.

6.2 THE documento `docs/` SHALL registrar el periodo de datos, los percentiles elegidos, la fecha de cálculo y la cantidad de lecturas usadas por estación.

6.3 THE `stations.ts` SHALL contener los valores calculados y un comentario que remita al documento.

6.4 THE UI, README y mensajes SHALL seguir declarando que los umbrales son de referencia del prototipo y no oficiales.

6.5 IF una estación tiene menos lecturas históricas que un mínimo definido en el diseño, THEN THE script SHALL marcarla como "umbral provisional" sin fallar.

6.6 WHEN cambian los umbrales, THE pruebas de dominio SHALL seguir pasando o actualizarse con su justificación.

### Requirement 7: Estación Río Frío sobre el río Cauca

**User Story:** Como mantenedor, quiero que el catálogo y los textos reflejen que la estación "RIO FRIO" del IDEAM está sobre el río Cauca.

#### Acceptance Criteria

7.1 THE catálogo `stations.ts` SHALL documentar que la estación `2611700158` ("RIO FRIO" en el IDEAM) está sobre el río Cauca y que "Río Frío" es solo el nombre de la estación (confirmado por el equipo).

7.2 THE UI, README y mensajes SHALL describir las estaciones de Riofrío y Bugalagrande como sobre el río Cauca y no SHALL sugerir que existe un río Frío monitoreado.

7.3 THE restricción de que no hay estación en el río Tuluá SHALL mantenerse en todo texto.

7.4 THE documentación SHALL indicar la fuente de la confirmación (equipo del proyecto) y la fecha, y recomendar contrastarla con los metadatos del IDEAM cuando haya oportunidad.

### Requirement 8: Fixtures reales

**User Story:** Como operador, quiero que la contingencia sin red use datos reales y no sintéticos.

#### Acceptance Criteria

8.1 WHEN se ejecuta `scripts/capture-fixtures.mjs`, THE script SHALL descargar respuestas reales de `bdmn-sqnh` para todas las estaciones catalogadas y guardarlas en `fixtures/`.

8.2 THE fixtures SHALL conservar los nombres de columna originales del IDEAM y se SHALL registrar la fecha de captura.

8.3 THE fixtures sintéticos actuales SHALL reemplazarse y las pruebas que dependan de ellos SHALL actualizarse.

8.4 THE fixtures SHALL no contener datos personales ni secretos.

### Requirement 9: Prueba contra DynamoDB Local

**User Story:** Como desarrollador, quiero probar el acceso a DynamoDB con un motor real para detectar errores que un repositorio en memoria no muestra.

#### Acceptance Criteria

9.1 THE suite de integración SHALL ejecutarse contra DynamoDB Local mediante Docker o un paquete equivalente.

9.2 THE pruebas SHALL cubrir: escritura condicional de lectura duplicada, `TransactWriteItems` de cambio de estado con outbox, idempotencia de `notify` por `eventId` + `chatId` y aislamiento de ítems de simulación.

9.3 WHERE Docker no esté disponible, THE suite SHALL omitir estas pruebas con un mensaje claro y el repositorio en memoria SHALL seguir usándose en las pruebas unitarias.

9.4 THE CI en GitHub Actions SHALL ejecutar estas pruebas.

### Requirement 10: Nombre oficial `river-ddos` y coherencia de documentación

**User Story:** Como colaborador, quiero un solo nombre en código, infraestructura y documentación.

#### Acceptance Criteria

10.1 THE repositorio SHALL usar `river-ddos` y no `riovigia` en paquetes npm (`@river-ddos/*`), bus de eventos, parámetros SSM (`/river-ddos/…`), nombres de recursos AWS, `Source` de eventos, `infra/lib/river-ddos-stack.ts`, `infra/bin/river-ddos.ts`, steering y specs.

10.2 THE namespace de métricas SHALL ser `RiverDDoS` y la clase del stack `RiverDdosStack`.

10.3 THE búsqueda de `riovigia` (sin distinguir mayúsculas) en el repo, excluyendo `node_modules` y `.git`, SHALL no devolver resultados, salvo menciones históricas explícitas en este spec.

10.4 THE `design.md` de `alert-engine` SHALL describir la regla de tendencia como nivel más reciente menos nivel más antiguo en la ventana de 24 h (Req 4.2).

10.5 THE README SHALL usar el texto de posicionamiento canónico y la atribución obligatoria.

10.6 IF el stack ya se desplegó con los nombres anteriores, THEN THE despliegue SHALL tratar el cambio de nombres de tabla, colas y bus como reemplazo de recursos y SHALL planificarse con respaldo de datos antes de `npm run deploy`.

---

### Requirement 11: Integración de notificaciones por Telegram

**User Story:** Como operador, quiero configurar el bot, obtener mi `CHAT_ID` y probar el envío de forma segura.

#### Acceptance Criteria

11.1 THE repositorio SHALL incluir `scripts/telegram-test.mjs` con los comandos `chat-id` y `send`, que lean el token solo de la variable de entorno `BOT_TOKEN` y nunca lo impriman.

11.2 THE guía `docs/telegram-setup.md` SHALL explicar cómo obtener el `CHAT_ID`, guardar el token en SSM `SecureString` bajo `/river-ddos/telegram-bot-token`, crear una suscripción manual mientras `/suscribir` no esté implementado y probar el envío.

11.3 THE token SHALL no aparecer en el repo, logs, URLs registradas ni mensajes de error. `.env` y `.env.*` SHALL estar en `.gitignore`.

11.4 THE mensaje de prueba SHALL llevar el prefijo "SIMULACIÓN".

11.5 WHEN `notify` falla al enviar a un chat con 400, 401 o 403, THE sistema SHALL registrar el código de estado sin el token ni el `chatId` y emitir la métrica `NotificationFailed`.

11.6 THE documentación SHALL aclarar que Telegram entrega el mensaje de inmediato, pero el dato del IDEAM puede tener hasta ~24 h de retraso y el sistema no es de tiempo real.
