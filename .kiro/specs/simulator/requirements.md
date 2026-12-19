# Requirements Document

## Introduction

Este spec define el simulador de RiverDDoS: escenarios guiados en el dominio, su envío por la API y la pantalla del panel web que los dispara y muestra el resultado. Permite demostrar el sistema completo de alertas (nivel, tendencia, evento, Telegram) sin esperar a que el río cambie.

El simulador reutiliza lo que ya existe: `parseSimulationRequest` (spec `alert-engine-gaps`, tarea 2.1), el aislamiento por `source: 'simulation'` y el prefijo "SIMULACIÓN" en mensajes. Este spec agrega lo que falta:

- La regla de tendencia necesita una serie con al menos 2 h de cobertura. Una lectura suelta de `POST /simulate` solo puede probar la regla de nivel. Por eso se agregan escenarios que envían una serie completa en un mensaje.
- El panel web aún no tiene pantalla de simulación.

> Monitoreo de tendencia del río Cauca con datos abiertos oficiales. Construimos el sistema completo de alertas y lo demostramos con simulación, listo para conectarse a fuentes de mayor frecuencia.

> Instituto de Hidrología, Meteorología y Estudios Ambientales (IDEAM), datos abiertos en datos.gov.co, licencia CC BY-SA 4.0. Datos crudos, no validados.

## Dependencias

Este spec se apoya en tareas pendientes de `alert-engine-gaps`. No las duplica.

| Tarea de `alert-engine-gaps` | Qué aporta aquí |
|---|---|
| 4.3 `api`: `POST /simulate` y estado real/simulado separados | Ruta y handler que este spec extiende |
| 5.1 Throttling y `grantSendMessages` | Límite de tasa y permiso de la cola |
| 4.1 / 4.2 `evaluate` con outbox y `notify` | Pipeline que procesa los escenarios |
| 6.1 Banner y separación de series | Base de la pantalla del simulador |

## Glossary

| Término | Definición |
|---|---|
| **Escenario** | Secuencia predefinida de lecturas simuladas de una estación, con marcas de tiempo escalonadas, que produce un estado de alerta esperado. |
| **Lectura manual** | Una sola lectura simulada con `levelCm` elegido por el usuario (contrato actual de `POST /simulate`). |
| **Serie de escenario** | Lista de `Reading` con `source: 'simulation'` que se envía en un único mensaje de evaluación. |
| **Estado esperado** | Estado de alerta que el escenario debe producir sobre una estación dada, según sus umbrales. |

Los demás términos son los de los specs `alert-engine` y `alert-engine-gaps`.

---

## Requirements

### Requirement 1: Escenarios en el dominio

**User Story:** Como demostrador, quiero escenarios predefinidos que produzcan cada estado de alerta, para mostrar el sistema sin armar lecturas a mano.

#### Acceptance Criteria

1.1 THE dominio SHALL exponer `SCENARIOS` con al menos estos identificadores: `normal`, `subida-rapida`, `vigilancia-por-nivel`, `alerta` y `recuperacion`.

1.2 WHEN se llama a `buildScenario(scenarioId, stationId, now)`, THE dominio SHALL devolver una serie de `Reading` ordenada por `timestamp` ascendente, con `source: 'simulation'`, `stationId` y `sensorId` del catálogo, y el último `timestamp` igual a `now`.

1.3 THE niveles de cada escenario SHALL calcularse a partir de los umbrales de la estación (`vigilanciaCm`, `alertaCm`, `riseLimitCm`) y nunca como cifras fijas, de modo que el escenario siga siendo válido si los umbrales cambian.

1.4 WHEN se evalúa la serie de `buildScenario` con `evaluateStation`, THE resultado SHALL coincidir con el estado esperado del escenario: `normal` → `normal`; `subida-rapida` → `vigilancia` con `trendApplied: true`; `vigilancia-por-nivel` → `vigilancia`; `alerta` → `alerta`; `recuperacion` → `normal`.

1.5 THE escenario `subida-rapida` SHALL cubrir al menos 2 h de serie, con una subida mayor que `riseLimitCm` y un último nivel menor o igual que `vigilanciaCm`, para que el estado `vigilancia` se deba solo a la tendencia.

1.6 THE todos los niveles generados SHALL ser enteros dentro del rango de `simulationLevelRange(stationId)`.

1.7 WHEN `scenarioId` o `stationId` no existen, THE dominio SHALL devolver un error tipificado en español, sin lanzar excepción.

1.8 THE funciones del escenario SHALL ser puras: la hora llega por parámetro y no usan `Date.now()` ni `Math.random()`.

### Requirement 2: Envío de escenarios por la API

**User Story:** Como demostrador, quiero disparar un escenario con una sola petición, para que el pipeline evalúe la serie completa.

#### Acceptance Criteria

2.1 WHEN `POST /simulate` recibe `{ stationId, scenario }` con un escenario válido, THE Lambda `api` SHALL construir la serie con `buildScenario(scenario, stationId, now)` y publicarla en la cola de evaluación como **un solo** mensaje con `source: 'simulation'`.

2.2 THE contrato existente `{ stationId, levelCm }` SHALL seguir funcionando sin cambios.

2.3 WHEN el cuerpo trae a la vez `scenario` y `levelCm`, o ninguno de los dos, THE Lambda `api` SHALL responder HTTP 400 en español y no publicar nada.

2.4 THE Lambda `api` SHALL ignorar `source`, `timestamp` y `readings` enviados por el cliente.

2.5 WHEN la publicación tiene éxito, THE Lambda `api` SHALL responder HTTP 202 con `stationId`, `scenario`, `timestamp`, `readingsCount` y `source: 'simulation'`.

2.6 THE Lambda `api` SHALL registrar cada llamada con Powertools Logger, con `stationId` y `scenario`, sin datos personales.

2.7 THE `api` SHALL limitarse a validar, llamar al dominio y enviar a SQS. No SHALL contener lógica de escenarios propia.

### Requirement 3: Resultado visible de la simulación

**User Story:** Como demostrador, quiero ver el estado resultante tras lanzar un escenario, para confirmar que el pipeline respondió.

#### Acceptance Criteria

3.1 THE endpoint de estado de la API SHALL devolver el estado simulado de cada estación en un campo separado del estado real, con `source`, `state`, `levelCm`, `lastTimestamp` y `updatedAt` (requisito 2.3 de `alert-engine-gaps`).

3.2 WHEN el usuario lanza un escenario, THE panel SHALL consultar el estado simulado a intervalos cortos hasta ver `lastTimestamp` igual o posterior al `timestamp` de la respuesta 202, o hasta un máximo de 30 s.

3.3 IF el máximo de espera se cumple sin cambio, THEN THE panel SHALL mostrar un mensaje que explique que el estado puede no cambiar si ya estaba en el estado esperado, y que Telegram solo se avisa cuando el estado cambia.

3.4 THE panel SHALL mostrar el estado esperado del escenario junto al estado obtenido.

### Requirement 4: Pantalla del simulador

**User Story:** Como demostrador, quiero una pantalla para elegir estación, escenario o nivel manual y ver el resultado.

#### Acceptance Criteria

4.1 THE panel SHALL ofrecer un selector de estación tomado de la API o del catálogo del dominio, sin duplicar IDs ni nombres en la interfaz.

4.2 THE panel SHALL ofrecer un botón por escenario, con nombre y descripción corta en español, y un control de nivel manual limitado al rango de `simulationLevelRange`.

4.3 WHEN el usuario pulsa un escenario o la lectura manual, THE panel SHALL pedir confirmación antes de enviar, con este aviso: la simulación puede enviar mensajes de Telegram con el prefijo "SIMULACIÓN" a suscriptores reales.

4.4 WHILE hay una petición en curso o durante un tiempo de espera local de 5 s tras enviar, THE panel SHALL deshabilitar los botones de envío.

4.5 WHEN la API responde 400, 429 o 5xx, THE panel SHALL mostrar un mensaje en español que indique la causa en lenguaje no técnico y SHALL permitir reintentar.

4.6 THE panel SHALL mostrar una vista previa del mensaje de Telegram del estado esperado, generada con `formatAlertMessage` con `source: 'simulation'`, de modo que el prefijo "SIMULACIÓN" aparezca en la vista previa.

4.7 THE pantalla SHALL ser utilizable con teclado y con lector de pantalla: botones etiquetados, diálogo de confirmación con foco gestionado y estado resultante anunciado.

### Requirement 5: Aislamiento visual

**User Story:** Como espectador, quiero distinguir sin duda qué es simulado y qué es real.

#### Acceptance Criteria

5.1 WHILE el panel muestra o acaba de producir datos simulados, THE panel SHALL mostrar un banner fijo y visible que diga que son datos simulados.

5.2 THE panel SHALL mostrar la serie simulada y la serie real en gráficas o indicadores distintos, con etiqueta de `source` en cada uno, y no SHALL combinarlas en una misma serie.

5.3 THE estado simulado SHALL usar un estilo visual distinto del estado real (etiqueta "SIMULACIÓN" además del color).

5.4 THE panel SHALL ofrecer una acción para ocultar los datos simulados y volver a la vista de datos reales.

### Requirement 6: Textos y límites del producto

**User Story:** Como responsable del producto, quiero que el simulador respete las restricciones del producto en cada texto.

#### Acceptance Criteria

6.1 THE textos del simulador SHALL estar en español de Colombia y no SHALL usar lenguaje que sugiera inmediatez ("tiempo real", "ahora mismo", "en vivo").

6.2 THE pantalla SHALL incluir el posicionamiento canónico, la atribución al IDEAM y el aviso de que los umbrales son de referencia, no oficiales, y de que no reemplaza avisos oficiales.

6.3 THE simulador SHALL operar solo sobre estaciones del río Cauca del catálogo y no SHALL mencionar el río Tuluá como monitoreado.

6.4 THE vista previa y los mensajes del escenario SHALL usar solo textos de `messages.ts`, sin redactar mensajes de alerta propios en la interfaz.

### Requirement 7: Pruebas

**User Story:** Como desarrollador, quiero pruebas que fijen el comportamiento de los escenarios.

#### Acceptance Criteria

7.1 THE dominio SHALL incluir pruebas de propiedades (fast-check) que, para toda estación del catálogo y toda `now` generada, verifiquen 1.2, 1.4 y 1.6 con `evaluateStation`.

7.2 THE dominio SHALL incluir pruebas unitarias de errores tipificados (1.7) y de pureza: dos llamadas con los mismos argumentos devuelven series iguales.

7.3 THE pruebas del handler `api` SHALL cubrir 2.1 a 2.5, incluido que no se publica nada ante una entrada inválida.

7.4 THE prueba de integración existente (`services/src/integration/simulation.test.ts`) SHALL ampliarse con un escenario `subida-rapida` que llegue a `notify` con el prefijo "SIMULACIÓN" y deje intacto el estado real.

7.5 THE pruebas de la pantalla SHALL verificar el banner (5.1), la confirmación previa (4.3) y el deshabilitado de botones (4.4).
