# Requirements Document

## Introduction

El motor de alertas es el núcleo del sistema RiverDDoS. Su responsabilidad es descargar lecturas de nivel del río Cauca desde el dataset abierto del IDEAM (`bdmn-sqnh` en datos.gov.co), evaluar el estado de cada estación con reglas de nivel y tendencia, mantener ese estado en DynamoDB de forma idempotente, y notificar a los suscriptores por Telegram exactamente una vez cuando el estado cambia. También soporta lecturas simuladas que viajan por la misma tubería sin mezclarse con datos reales.

Los datos provienen de la API Socrata del Portal Nacional de Datos Abiertos:
`https://www.datos.gov.co/resource/bdmn-sqnh.json`

Campos relevantes: `codigoestacion`, `codigosensor`, `fechaobservacion` (ISO-8601 UTC), `valorobservado` (metros), `nombreestacion`, `municipio`, `latitud`, `longitud`, `unidadmedida`.

> Instituto de Hidrología, Meteorología y Estudios Ambientales (IDEAM), datos abiertos en datos.gov.co, licencia CC BY-SA 4.0. Datos crudos, no validados.

---

## Glossary

| Término | Definición |
|---|---|
| **Sistema** | El motor de alertas de RiverDDoS en su conjunto (Lambdas `ingest`, `evaluate`, `notify`, infraestructura SQS/SNS/EventBridge, DynamoDB). |
| **Lectura** | Un registro normalizado al tipo `Reading`: `{ stationId, sensorId, timestamp, levelCm, source }`. La unidad interna es siempre centímetros. |
| **Estación** | Una estación hidrométrica del IDEAM catalogada en `packages/domain/src/stations.ts`. Las estaciones monitoreadas son las del río Cauca en la zona Centro del Valle. |
| **Estado de alerta** | Uno de tres valores: `normal`, `vigilancia`, `alerta`. Calculado aplicando reglas de nivel y tendencia sobre la serie de lecturas de una estación. |
| **Regla de nivel** | Compara el último nivel registrado contra umbrales de referencia (percentiles históricos, no oficiales) para determinar el estado. |
| **Regla de tendencia** | Compara la subida acumulada de nivel en las últimas 24 horas contra un límite configurado por estación. |
| **Frescura** | Tiempo transcurrido desde la última lectura válida disponible para una estación. Una lectura se considera atrasada si tiene más de 25 horas de antigüedad. |
| **Simulación** | Lectura generada sintéticamente con `source: 'simulation'`. Nunca se mezcla con datos reales en evaluación, almacenamiento, panel ni mensajes. |
| **Dato real** | Lectura descargada del IDEAM con `source: 'ideam'`. |
| **Suscriptor** | Usuario de Telegram que registró su `chatId` y municipio mediante el comando `/suscribir`. |
| **DLQ** | Cola de mensajes fallidos (Dead Letter Queue) de SQS. Recibe mensajes que no pudieron procesarse tras el número máximo de reintentos. |
| **Idempotencia** | Propiedad que garantiza que procesar el mismo mensaje SQS más de una vez no produce efectos secundarios adicionales (doble escritura en DynamoDB, doble notificación). |
| **Lambda `ingest`** | Handler que descarga lecturas del IDEAM, las normaliza y las publica en la cola SQS de evaluación. |
| **Lambda `evaluate`** | Handler que consume mensajes SQS, aplica reglas de dominio y persiste el estado de alerta en DynamoDB. |
| **Lambda `notify`** | Handler que consume eventos de cambio de estado del bus `river-ddos` y envía mensajes Telegram a suscriptores del municipio afectado. |
| **Bus `river-ddos`** | EventBridge bus propio del sistema. Recibe eventos `StationStateChanged` publicados por `evaluate`. |
| **EventBridge Scheduler** | Disparador periódico (cada hora) que invoca la Lambda `ingest`. |

---

## Requirements

### Requirement 1: Ingesta de lecturas IDEAM

**User Story:** Como operador del sistema, quiero que las lecturas del IDEAM se descarguen y normalicen automáticamente cada hora para mantener el estado de las estaciones actualizado sin intervención manual.

#### Acceptance Criteria

1.1 WHEN el EventBridge Scheduler dispara la Lambda `ingest`, THE sistema SHALL consultar la API Socrata `bdmn-sqnh` filtrando por los `codigoestacion` de las estaciones catalogadas y recuperar todas las lecturas de las últimas 26 horas.

1.2 WHEN la respuesta de la API contiene registros, THE sistema SHALL convertir el campo `valorobservado` de metros a centímetros y construir un objeto `Reading` con `source: 'ideam'` por cada registro.

1.3 WHEN la API Socrata devuelve un error HTTP o no responde en 10 segundos, THE sistema SHALL cargar las lecturas desde los fixtures de contingencia almacenados localmente y registrar el evento en el log estructurado.

1.4 THE sistema SHALL publicar cada lote de lecturas normalizadas como un mensaje en la cola SQS de evaluación, incluyendo el campo `source` en el payload.

1.5 WHEN la Lambda `ingest` se ejecuta más de una vez en el mismo intervalo horario, THE sistema SHALL producir mensajes SQS con los mismos `stationId` y `timestamp`, de modo que `evaluate` pueda detectar y descartar duplicados.

---

### Requirement 2: Normalización y validación de lecturas

**User Story:** Como sistema, quiero rechazar lecturas malformadas antes de que entren al pipeline de evaluación para evitar estados de alerta incorrectos.

#### Acceptance Criteria

2.1 THE sistema SHALL rechazar cualquier registro del IDEAM cuyo `valorobservado` no sea un número positivo, registrando el rechazo en el log con el `codigoestacion` y el `fechaobservacion` del registro inválido.

2.2 THE sistema SHALL rechazar cualquier registro cuyo `fechaobservacion` no sea una fecha ISO-8601 válida o sea posterior al instante de ingesta.

2.3 THE sistema SHALL rechazar cualquier registro cuyo `codigoestacion` no figure en el catálogo de estaciones (`stations.ts`), sin interrumpir el procesamiento de los registros válidos del mismo lote.

2.4 WHEN un registro pasa todas las validaciones, THE sistema SHALL representar el nivel en centímetros como número entero redondeado al entero más cercano antes de almacenarlo.

---

### Requirement 3: Idempotencia en la evaluación

**User Story:** Como operador, quiero que el sistema tolere la re-entrega de mensajes SQS sin generar estados duplicados ni notificaciones dobles.

#### Acceptance Criteria

3.1 WHEN la Lambda `evaluate` recibe un mensaje SQS con una `Reading` cuyo par `(stationId, timestamp)` ya existe en DynamoDB, THE sistema SHALL descartar el mensaje sin modificar el estado existente ni publicar ningún evento en el bus.

3.2 WHEN la Lambda `evaluate` escribe el nuevo estado de una estación en DynamoDB, THE sistema SHALL usar una escritura condicional que falla si el ítem ya existe con ese mismo `(stationId, timestamp)`, garantizando atomicidad ante concurrencia.

3.3 WHEN la escritura condicional falla porque el ítem ya existe, THE sistema SHALL considerar el mensaje procesado exitosamente y eliminarlo de la cola SQS sin reintentar.

---

### Requirement 4: Evaluación de estado por estación

**User Story:** Como residente de un municipio ribereño, quiero recibir alertas precisas basadas en el nivel actual y la tendencia del río para tomar decisiones a tiempo.

#### Acceptance Criteria

4.1 WHEN la Lambda `evaluate` procesa lecturas de una estación, THE sistema SHALL aplicar la **regla de nivel**: si el último nivel supera el umbral de `alerta` de la estación, el estado resultante es `alerta`; si supera el umbral de `vigilancia` pero no el de `alerta`, el estado es `vigilancia`; en otro caso, `normal`.

4.2 WHEN la Lambda `evaluate` procesa lecturas de una estación, THE sistema SHALL aplicar la **regla de tendencia**: si la diferencia entre el nivel más reciente y el nivel más antiguo disponible dentro de las últimas 24 horas supera el límite de subida configurado para la estación, el estado no puede ser inferior a `vigilancia`.

4.3 WHEN tanto la regla de nivel como la regla de tendencia producen estados distintos, THE sistema SHALL asignar el estado de mayor severidad (orden: `normal` < `vigilancia` < `alerta`).

4.4 THE sistema SHALL comparar niveles usando desigualdad estricta (`>`); igualdad exacta al umbral no activa el estado superior.

4.5 WHEN la serie de lecturas disponibles para una estación cubre menos de 2 horas, THE sistema SHALL aplicar únicamente la regla de nivel y omitir la regla de tendencia, registrando el motivo en el log.

4.6 WHEN la evaluación de una estación produce un estado diferente al estado previo almacenado en DynamoDB, THE sistema SHALL publicar un evento `StationStateChanged` en el bus `river-ddos` con los campos: `stationId`, `municipio`, `estadoAnterior`, `estadoNuevo`, `nivelCm`, `timestamp`, `source`.

4.7 WHEN la evaluación de una estación produce el mismo estado que el estado previo almacenado, THE sistema SHALL no publicar ningún evento en el bus.

---

### Requirement 5: Frescura del dato

**User Story:** Como usuario del panel web, quiero saber si los datos de una estación están desactualizados para no interpretar un estado de "normal" como evidencia de que el río está bajo cuando en realidad no hay datos recientes.

#### Acceptance Criteria

5.1 THE sistema SHALL registrar en DynamoDB el `timestamp` de la lectura más reciente por estación junto a su estado de alerta calculado.

5.2 WHEN el tiempo transcurrido entre el `timestamp` de la última lectura almacenada y el instante de evaluación supera 25 horas, THE sistema SHALL marcar la estación con `dataFreshness: 'stale'` en su registro DynamoDB.

5.3 WHILE una estación tiene `dataFreshness: 'stale'`, THE sistema SHALL mantener el último estado calculado visible en la API y en el panel, pero incluir la marca de dato atrasado en la respuesta.

5.4 WHEN la Lambda `ingest` descarga lecturas nuevas para una estación marcada como `stale`, THE sistema SHALL restablecer `dataFreshness: 'fresh'` tras la evaluación exitosa.

5.5 IF una estación lleva más de 48 horas sin lecturas válidas, THEN THE sistema SHALL asignar `dataFreshness: 'unavailable'` y presentar el estado como indeterminado en el panel.

---

### Requirement 6: Estación sin datos

**User Story:** Como operador, quiero que el sistema maneje el caso en que una estación no reporta datos sin que eso bloquee el procesamiento de las demás estaciones.

#### Acceptance Criteria

6.1 WHEN la API del IDEAM no devuelve registros para una estación en particular dentro del período de ingesta, THE sistema SHALL conservar el estado y la marca de frescura existentes en DynamoDB para esa estación sin sobrescribirlos.

6.2 WHEN ninguna estación en el catálogo tiene lecturas en la respuesta de la API, THE sistema SHALL registrar una alerta operacional en el log y no publicar ningún mensaje SQS.

6.3 IF la Lambda `evaluate` recibe un mensaje con un `stationId` que no existe en el catálogo de estaciones, THEN THE sistema SHALL descartar el mensaje y registrar el `stationId` desconocido en el log sin mover el mensaje a la DLQ.

---

### Requirement 7: Notificación Telegram por cambio de estado

**User Story:** Como suscriptor de un municipio, quiero recibir un único mensaje de Telegram cuando el estado del río cambia para estar informado sin recibir spam.

#### Acceptance Criteria

7.1 WHEN el bus `river-ddos` recibe un evento `StationStateChanged`, THE sistema SHALL enviar un mensaje Telegram a cada suscriptor del `municipio` afectado exactamente una vez por transición de estado.

7.2 THE sistema SHALL redactar el mensaje en español de Colombia, en lenguaje no técnico, con el nombre del municipio, el estado nuevo (`Normal`, `Vigilancia` o `Alerta`), el nivel actual en centímetros y la advertencia de que los umbrales no son oficiales.

7.3 WHEN el campo `source` del evento es `'simulation'`, THE sistema SHALL incluir el prefijo **"SIMULACIÓN"** al inicio del mensaje Telegram y no mezclar el estado simulado con el estado real de la estación en DynamoDB.

7.4 WHEN la API de Telegram devuelve un error recuperable (HTTP 429 o 5xx), THE sistema SHALL reintentar el envío con retroceso exponencial hasta 3 veces antes de considerar el intento fallido.

7.5 WHEN el número de reintentos se agota para un `chatId`, THE sistema SHALL mover el mensaje de notificación a la DLQ de SQS para inspección manual, sin interrumpir el envío a los demás suscriptores del mismo municipio.

7.6 WHEN la API de Telegram devuelve HTTP 403 (bot bloqueado por el usuario), THE sistema SHALL eliminar la suscripción del `chatId` afectado de DynamoDB y no reintentar el envío.

7.7 THE sistema SHALL enviar al menos un mensaje de Telegram por cada transición de estado (`normal→vigilancia`, `normal→alerta`, `vigilancia→alerta`, `alerta→vigilancia`, `alerta→normal`, `vigilancia→normal`).

---

### Requirement 8: Tolerancia a mensajes duplicados en SQS

**User Story:** Como operador, quiero que el sistema tolere la semántica de entrega at-least-once de SQS sin producir notificaciones duplicadas a los suscriptores.

#### Acceptance Criteria

8.1 WHEN SQS entrega el mismo mensaje `StationStateChanged` más de una vez a la Lambda `notify`, THE sistema SHALL enviar el mensaje Telegram a cada suscriptor exactamente una vez por duplicado detectado, usando el `eventId` como clave de deduplicación en DynamoDB.

8.2 WHEN la Lambda `notify` detecta que un `eventId` ya fue procesado, THE sistema SHALL marcar el mensaje SQS como procesado exitosamente sin reenviar la notificación Telegram.

8.3 THE sistema SHALL conservar el registro de `eventId` procesados durante al menos 24 horas para cubrir la ventana de visibilidad máxima de SQS.

---

### Requirement 9: Lecturas simuladas

**User Story:** Como desarrollador o demostrador, quiero inyectar lecturas simuladas que activen el pipeline completo sin contaminar los datos reales ni engañar a los suscriptores.

#### Acceptance Criteria

9.1 WHEN el endpoint `POST /simulate` de la API recibe una lectura con un nivel y una estación válidos, THE sistema SHALL construir un objeto `Reading` con `source: 'simulation'` y publicarlo en la misma cola SQS que las lecturas reales.

9.2 WHEN la Lambda `evaluate` procesa una lectura simulada, THE sistema SHALL evaluar el estado usando las mismas reglas de nivel y tendencia que para datos reales, pero almacenar el resultado en un ítem DynamoDB separado (clave de partición que incluya `source: 'simulation'`), nunca sobreescribiendo el estado real.

9.3 WHEN una lectura simulada produce un cambio de estado, THE sistema SHALL publicar un evento `StationStateChanged` con `source: 'simulation'` en el bus `river-ddos`.

9.4 WHEN la Lambda `notify` procesa un evento con `source: 'simulation'`, THE sistema SHALL enviar el mensaje Telegram con el prefijo "SIMULACIÓN" a los suscriptores del municipio, utilizando el mismo canal de entrega que las alertas reales.

9.5 THE sistema SHALL rechazar peticiones a `POST /simulate` que superen el límite de tasa configurado en API Gateway, devolviendo HTTP 429.

9.6 THE sistema SHALL garantizar que ninguna lectura simulada modifique el estado real de la estación (`dataFreshness`, estado de alerta, `timestamp` de última lectura real) en DynamoDB.

---

### Requirement 10: Observabilidad y operación

**User Story:** Como operador, quiero logs estructurados y métricas en cada Lambda para diagnosticar fallos sin acceder a datos personales de los suscriptores.

#### Acceptance Criteria

10.1 THE sistema SHALL emitir logs estructurados en cada handler usando AWS Lambda Powertools Logger, incluyendo `stationId`, `source`, `estadoNuevo` y el resultado de cada operación de escritura en DynamoDB, sin incluir `chatId` ni ningún dato personal.

10.2 THE sistema SHALL registrar una métrica CloudWatch de tipo `Count` llamada `StateChanged` cada vez que se publica un evento `StationStateChanged` en el bus, etiquetada con `stationId` y `source`.

10.3 THE sistema SHALL registrar una métrica `NotificationFailed` por cada envío Telegram que se agota en reintentos, etiquetada con `municipio`.

10.4 IF una Lambda termina con error no controlado, THEN THE sistema SHALL registrar el error completo en CloudWatch Logs con nivel `ERROR` y propagar el error para que SQS active el mecanismo de reintento.

10.5 THE sistema SHALL instrumentar cada handler con AWS X-Ray para trazabilidad distribuida entre `ingest`, `evaluate` y `notify`.
