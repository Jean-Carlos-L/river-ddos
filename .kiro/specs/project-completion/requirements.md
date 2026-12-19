# Requirements Document

## Introduction

Este spec cubre únicamente lo que **ningún otro spec implementa** para cerrar el MVP de RiverDDoS. No repite trabajo de los specs existentes:

- `alert-engine`: dominio, reglas, ingesta, evaluación, notificación e infraestructura base. Completo.
- `alert-engine-gaps`: outbox, `claimDelivery`, handlers `api` y `telegram-bot`, throttling de `POST /simulate`, banner de simulación, textos canónicos, CI con DynamoDB Local, documentación del posicionamiento.
- `simulator`: escenarios, `parseSimulationBody`, panel del simulador, diálogo de confirmación, vista previa de Telegram y guion de demostración.

Lo que este spec agrega:

1. Un endpoint de historial de lecturas, porque `GET /stations` solo devuelve el estado actual.
2. El panel principal de monitoreo: mapa Leaflet, gráfica de tendencia, frescura del dato y estados de carga y error.
3. El alojamiento del panel en S3 y CloudFront.
4. La publicación continua: build del panel, `synth` y despliegue en GitHub Actions.
5. Observabilidad operativa: alarmas de DLQ y de errores de Lambda con un tópico SNS.
6. Una prueba de humo posterior al despliegue, un script de registro del webhook de Telegram y un interruptor para deshabilitar `POST /simulate`.
7. Higiene del repositorio y un runbook de operación.

Aplican las restricciones del producto: el dato no es en tiempo real, no se cubre el río Tuluá, los umbrales no son oficiales, el panel no reemplaza avisos oficiales y toda simulación se etiqueta y se separa del dato real.

## Glossary

- **Panel**: aplicación web React en `apps/web` que consume solo la API.
- **API**: Lambda `api` detrás de API Gateway HTTP.
- **Stack**: único stack CDK en `infra/lib/river-ddos-stack.ts`.
- **Estación**: punto de medición definido en `packages/domain/src/stations.ts`.
- **Fuente**: origen de un dato; `ideam` (real) o `simulation` (simulado).
- **Lectura**: nivel del río en centímetros con marca de tiempo, estación y Fuente.
- **Historial**: serie de Lecturas de una Estación y una Fuente en una ventana de tiempo.
- **Frescura**: clasificación del dato como `fresh`, `stale` o `unavailable` según su antigüedad.
- **Mapa**: componente Leaflet del Panel que muestra las Estaciones.
- **Gráfica de tendencia**: componente Recharts del Panel que muestra un Historial.
- **Bucket del Panel**: bucket S3 privado con los archivos estáticos del Panel.
- **Distribución**: distribución CloudFront que sirve el Bucket del Panel.
- **Flujo de CI**: workflow de GitHub Actions `.github/workflows/ci.yml`.
- **Flujo de CD**: workflow de GitHub Actions `.github/workflows/deploy.yml`.
- **Tópico de Alertas Operativas**: tópico SNS que recibe las alarmas de CloudWatch.
- **DLQ**: cola SQS de mensajes fallidos, una para `evaluation-queue` y otra para `notify-queue`.
- **Prueba de Humo**: script `scripts/smoke-test.mjs` que verifica un despliegue.
- **Script de Webhook**: script `scripts/set-webhook.mjs` que registra el webhook de Telegram.
- **Interruptor de Simulación**: valor de contexto del Stack que habilita o deshabilita `POST /simulate`.
- **Repositorio**: el repositorio git del proyecto.

## Requirements

### Requirement 1: Historial de lecturas por estación

**User Story:** Como residente, quiero ver cómo ha cambiado el nivel del río en las últimas horas, para entender la tendencia y no solo el valor actual.

#### Acceptance Criteria

1. WHEN el cliente solicita `GET /stations/{stationId}/readings`, THE API SHALL responder 200 con el Historial de las últimas 48 horas de esa Estación.
2. THE API SHALL devolver el Historial de la Fuente `ideam` y el de la Fuente `simulation` en campos separados, cada uno con su campo `source`.
3. THE API SHALL ordenar cada Historial por marca de tiempo ascendente.
4. THE API SHALL incluir en cada Lectura la marca de tiempo en milisegundos y el nivel en centímetros.
5. IF la Estación solicitada no existe en el catálogo, THEN THE API SHALL responder 404 con un mensaje en español sin consultar DynamoDB.
6. IF una Fuente no tiene Lecturas en la ventana, THEN THE API SHALL devolver una lista vacía para esa Fuente y responder 200.
7. THE repositories.ts SHALL ser el único módulo que consulta las Lecturas de DynamoDB para el Historial.
8. THE repositories.ts SHALL consultar el Historial por rango de tiempo sin leer toda la tabla.
9. WHEN el cliente solicita `GET /stations/{stationId}/readings`, THE API SHALL incluir el encabezado CORS del origen de la Distribución.
10. THE Stack SHALL aplicar a `GET /stations/{stationId}/readings` un límite de tasa propio.

### Requirement 2: Mapa de estaciones

**User Story:** Como residente del Centro del Valle, quiero ver en un mapa dónde están las estaciones y en qué estado están, para ubicar rápido la que me interesa.

#### Acceptance Criteria

1. WHEN el Panel termina de cargar el estado de las Estaciones, THE Mapa SHALL mostrar un marcador por Estación en sus coordenadas del catálogo.
2. THE Mapa SHALL colorear cada marcador según el estado de alerta de la Fuente `ideam` de la Estación.
3. THE Mapa SHALL acompañar el color de cada marcador con una etiqueta de texto del estado, para no depender solo del color.
4. WHEN el usuario selecciona un marcador, THE Panel SHALL mostrar el nombre de la Estación, el municipio, el nivel en centímetros, el estado y la Frescura.
5. WHEN la Fuente `ideam` de una Estación no tiene dato, THE Mapa SHALL mostrar el marcador en estilo neutro con la etiqueta "Sin datos".
6. THE Mapa SHALL mostrar la atribución de los mapas base y la atribución obligatoria del IDEAM.
7. THE Mapa SHALL ser operable con teclado, con marcadores enfocables y descripción accesible.
8. THE Mapa SHALL mostrar solo las Estaciones del río Cauca incluidas en el catálogo.

### Requirement 3: Gráfica de tendencia

**User Story:** Como residente, quiero una gráfica del nivel de las últimas horas, para ver si el río sube o baja.

#### Acceptance Criteria

1. WHEN el usuario selecciona una Estación, THE Panel SHALL solicitar su Historial a la API y mostrar la Gráfica de tendencia.
2. THE Gráfica de tendencia SHALL dibujar los umbrales de vigilancia y alerta de la Estación como líneas de referencia rotuladas.
3. THE Gráfica de tendencia SHALL dibujar el Historial de la Fuente `ideam` en una serie independiente del Historial de la Fuente `simulation`.
4. WHERE el usuario activa la vista de simulación, THE Gráfica de tendencia SHALL mostrar el Historial simulado con la etiqueta "SIMULACIÓN" y estilo distinto al dato real.
5. WHILE el Historial se está cargando, THE Panel SHALL mostrar un indicador de carga en el área de la gráfica.
6. IF la solicitud del Historial falla, THEN THE Panel SHALL mostrar un mensaje de error en español y un botón para reintentar.
7. IF el Historial de la Fuente `ideam` está vacío, THEN THE Gráfica de tendencia SHALL mostrar el mensaje "Sin lecturas en las últimas 48 horas".
8. THE Panel SHALL ofrecer una tabla de texto con los mismos valores de la Gráfica de tendencia como alternativa accesible.
9. THE Panel SHALL rotular las marcas de tiempo de la Gráfica de tendencia con la hora local de Colombia.

### Requirement 4: Frescura del dato y avisos de uso

**User Story:** Como residente, quiero saber qué tan viejo es el dato, para no confundirlo con una medición en vivo.

#### Acceptance Criteria

1. THE Panel SHALL mostrar para cada Estación la hora de la última Lectura y su Frescura.
2. WHILE la Frescura de una Estación es `stale`, THE Panel SHALL mostrar un aviso visible de que el dato está desactualizado.
3. WHILE la Frescura de una Estación es `unavailable`, THE Panel SHALL mostrar un aviso visible de que no hay dato reciente y no SHALL mostrar el estado de alerta como vigente.
4. THE Panel SHALL mostrar un aviso permanente de que los datos del IDEAM pueden llegar con hasta 24 horas de retraso.
5. THE Panel SHALL mostrar un aviso permanente de que los umbrales son de referencia y de que el Panel no reemplaza los avisos oficiales.
6. THE Panel SHALL mostrar la atribución del IDEAM con su licencia CC BY-SA 4.0 en todas las vistas de datos.
7. THE Panel SHALL evitar términos que impliquen inmediatez, como "en vivo" o "tiempo real", salvo para negarlos.

### Requirement 5: Estados de carga, error y actualización del panel

**User Story:** Como usuario, quiero que el panel se comporte de forma clara cuando carga o falla, para saber qué está pasando.

#### Acceptance Criteria

1. WHILE el Panel carga el estado inicial, THE Panel SHALL mostrar un indicador de carga en lugar del Mapa y de la lista de Estaciones.
2. IF `GET /stations` falla, THEN THE Panel SHALL mostrar un mensaje de error en español y un botón para reintentar.
3. WHILE el Panel permanece abierto, THE Panel SHALL volver a consultar `GET /stations` cada 10 minutos.
4. WHEN el Panel actualiza los datos, THE Panel SHALL mostrar la hora de la última consulta exitosa.
5. IF una actualización periódica falla, THEN THE Panel SHALL conservar los datos previos y mostrar un aviso de que la actualización falló.
6. WHEN el usuario cierra o abandona la página, THE Panel SHALL cancelar las consultas periódicas y las solicitudes en curso.
7. THE Panel SHALL tratar el dato real y el dato simulado como separados en todos los estados de carga y error.

### Requirement 6: Accesibilidad y presentación adaptable

**User Story:** Como residente que usa el celular, quiero un panel legible en cualquier pantalla y accesible.

#### Acceptance Criteria

1. THE Panel SHALL ser utilizable en anchos de pantalla desde 360 px sin desplazamiento horizontal de la página.
2. THE Panel SHALL mostrar el nombre y el estado de cada Estación en una lista de texto además del Mapa.
3. THE Panel SHALL usar combinaciones de color con contraste mínimo 4.5:1 para el texto.
4. THE Panel SHALL declarar el idioma `es-CO` en el documento.
5. THE Panel SHALL anunciar los cambios de estado de carga y de error mediante regiones `aria-live`.
6. THE Panel SHALL permitir operar todos los controles solo con teclado, con foco visible.

### Requirement 7: Alojamiento del panel en S3 y CloudFront

**User Story:** Como operador, quiero que el panel se sirva de forma segura y barata, para publicarlo sin administrar servidores.

#### Acceptance Criteria

1. THE Stack SHALL crear un Bucket del Panel con acceso público bloqueado, cifrado en reposo y `enforceSSL`.
2. THE Stack SHALL crear una Distribución que lea el Bucket del Panel mediante Origin Access Control.
3. THE Distribución SHALL redirigir HTTP a HTTPS y usar `index.html` como objeto raíz.
4. WHEN la Distribución recibe una solicitud de ruta inexistente, THE Distribución SHALL responder `index.html` con código 200 para las rutas del Panel.
5. THE Distribución SHALL añadir los encabezados `Strict-Transport-Security`, `X-Content-Type-Options` y `Referrer-Policy`.
6. THE Distribución SHALL añadir un `Content-Security-Policy` que permita únicamente el origen de la API, los mosaicos del mapa base y los recursos propios.
7. THE Stack SHALL exportar como salidas la URL de la Distribución, el nombre del Bucket del Panel, el identificador de la Distribución, la URL de la API y la URL de la Función del webhook de Telegram.
8. THE Stack SHALL configurar CORS de la API para permitir solo el origen de la Distribución y, en desarrollo, `http://localhost:5173`.
9. THE Stack SHALL otorgar permisos al Bucket del Panel mediante `grantRead*` y `grantWrite*` y sin políticas inline amplias.
10. THE Stack SHALL conservar el Bucket del Panel al eliminar el stack solo si contiene datos distintos de los generados por el build.

### Requirement 8: Publicación del panel

**User Story:** Como operador, quiero publicar el panel con un solo comando, para evitar pasos manuales propensos a error.

#### Acceptance Criteria

1. WHEN se ejecuta el despliegue del Stack, THE Stack SHALL publicar los archivos del build del Panel en el Bucket del Panel.
2. WHEN se publican archivos nuevos, THE Stack SHALL invalidar la caché de la Distribución.
3. THE Panel SHALL recibir la URL de la API como `VITE_API_URL` en tiempo de build y no SHALL incluir otras direcciones fijas de entornos.
4. IF el build del Panel no existe al sintetizar el Stack, THEN THE Stack SHALL fallar con un mensaje que indica ejecutar `npm run build:web`.
5. THE `npm run deploy` SHALL construir el Panel antes de desplegar el Stack.
6. THE Stack SHALL asignar al `index.html` una caché corta y a los archivos con hash una caché larga.

### Requirement 9: Integración continua ampliada

**User Story:** Como desarrollador, quiero que cada cambio verifique todo el proyecto, para detectar roturas antes de desplegar.

#### Acceptance Criteria

1. WHEN se abre un pull request o se hace push a `main`, THE Flujo de CI SHALL ejecutar `npm run build:web`.
2. WHEN se abre un pull request o se hace push a `main`, THE Flujo de CI SHALL ejecutar `npm run synth`.
3. IF cualquier paso del Flujo de CI falla, THEN THE Flujo de CI SHALL marcar el flujo como fallido.
4. THE Flujo de CI SHALL cancelar las ejecuciones anteriores de la misma rama cuando llega una nueva.
5. THE Flujo de CI SHALL ejecutarse con permisos de solo lectura del contenido y sin acceso a credenciales de AWS.
6. THE Flujo de CI SHALL fijar versiones de las acciones de terceros mediante etiqueta de versión mayor o SHA.

### Requirement 10: Despliegue continuo

**User Story:** Como operador, quiero desplegar desde GitHub de forma controlada y sin claves permanentes.

#### Acceptance Criteria

1. WHEN se ejecuta manualmente el Flujo de CD, THE Flujo de CD SHALL ejecutar typecheck, pruebas, build del Panel y `cdk deploy`.
2. THE Flujo de CD SHALL autenticarse en AWS mediante OIDC con un rol de IAM y sin claves de acceso almacenadas.
3. THE Flujo de CD SHALL requerir la aprobación del entorno `production` de GitHub antes de desplegar.
4. THE Flujo de CD SHALL ejecutar la Prueba de Humo después del despliegue.
5. IF la Prueba de Humo falla, THEN THE Flujo de CD SHALL marcar el flujo como fallido y publicar el resultado en el resumen del flujo.
6. THE Flujo de CD SHALL ejecutar un solo despliegue a la vez mediante un grupo de concurrencia, sin cancelar el que está en curso.
7. THE Flujo de CD SHALL declarar permisos `id-token: write` y `contents: read` y ningún otro.
8. THE Repositorio SHALL documentar en `docs/` la política de confianza OIDC y los permisos mínimos del rol de despliegue.

### Requirement 11: Alarmas operativas

**User Story:** Como operador, quiero enterarme cuando el sistema falla, para actuar antes de que los suscriptores lo noten.

#### Acceptance Criteria

1. THE Stack SHALL crear un Tópico de Alertas Operativas con cifrado en reposo.
2. WHERE el contexto del Stack define `alertEmail`, THE Stack SHALL suscribir ese correo al Tópico de Alertas Operativas.
3. WHEN una DLQ contiene al menos un mensaje, THE Stack SHALL activar una alarma que notifica al Tópico de Alertas Operativas.
4. WHEN una Lambda registra errores en dos períodos consecutivos de cinco minutos, THE Stack SHALL activar una alarma que notifica al Tópico de Alertas Operativas.
5. WHEN la métrica `NotificationFailed` es mayor que cero en un período de cinco minutos, THE Stack SHALL activar una alarma que notifica al Tópico de Alertas Operativas.
6. WHEN la alarma de antigüedad del outbox existente se activa, THE Stack SHALL notificar al Tópico de Alertas Operativas.
7. THE Stack SHALL tratar los datos faltantes de las alarmas como no incumplimiento.
8. THE Stack SHALL crear un tablero de CloudWatch con la profundidad de las colas, los errores de las Lambdas y la métrica `StateChanged`.
9. THE Tópico de Alertas Operativas SHALL excluir de sus mensajes los identificadores de chat de Telegram y los tokens.

### Requirement 12: Prueba de humo posterior al despliegue

**User Story:** Como operador, quiero confirmar que el despliegue funciona, para no descubrir fallos por quejas de usuarios.

#### Acceptance Criteria

1. WHEN se ejecuta la Prueba de Humo, THE Prueba de Humo SHALL solicitar la URL de la Distribución y verificar respuesta 200 con el documento del Panel.
2. WHEN se ejecuta la Prueba de Humo, THE Prueba de Humo SHALL solicitar `GET /stations` y verificar respuesta 200 con una lista que contiene todas las Estaciones del catálogo.
3. WHEN se ejecuta la Prueba de Humo, THE Prueba de Humo SHALL solicitar `GET /stations/{stationId}/readings` de una Estación y verificar respuesta 200 con los campos de ambas Fuentes.
4. WHEN se ejecuta la Prueba de Humo, THE Prueba de Humo SHALL enviar una solicitud al webhook de Telegram sin el secreto y verificar que la respuesta es 401 o 403.
5. THE Prueba de Humo SHALL NOT enviar `POST /simulate` ni ningún mensaje a suscriptores.
6. IF una verificación falla, THEN THE Prueba de Humo SHALL terminar con código distinto de cero e indicar cuál verificación falló.
7. THE Prueba de Humo SHALL obtener las URLs desde las salidas del Stack y no desde valores escritos en el código.
8. THE Prueba de Humo SHALL abandonar cada solicitud tras 10 segundos.
9. THE Prueba de Humo SHALL excluir tokens y secretos de su salida.

### Requirement 13: Registro del webhook de Telegram

**User Story:** Como operador, quiero registrar el webhook con un comando, para no ejecutar solicitudes manuales con secretos.

#### Acceptance Criteria

1. WHEN se ejecuta el Script de Webhook, THE Script de Webhook SHALL leer el token y el secreto desde SSM Parameter Store bajo `/river-ddos/`.
2. WHEN se ejecuta el Script de Webhook, THE Script de Webhook SHALL leer la URL de la Función del webhook desde las salidas del Stack.
3. WHEN se ejecuta el Script de Webhook, THE Script de Webhook SHALL llamar a `setWebhook` de Telegram con esa URL y el secreto.
4. WHEN termina `setWebhook`, THE Script de Webhook SHALL consultar `getWebhookInfo` y confirmar que la URL registrada coincide.
5. IF Telegram rechaza la solicitud, THEN THE Script de Webhook SHALL terminar con código distinto de cero e informar el código de error sin imprimir el token ni el secreto.
6. THE Script de Webhook SHALL NOT recibir el token ni el secreto como argumento de línea de comandos.
7. THE Script de Webhook SHALL ser idempotente: repetirlo con los mismos valores deja el mismo webhook registrado.

### Requirement 14: Interruptor de simulación

**User Story:** Como operador, quiero poder apagar `POST /simulate` fuera de las demostraciones, para evitar que terceros disparen mensajes a los suscriptores.

#### Acceptance Criteria

1. WHERE el contexto del Stack define `simulateEnabled` como `false`, THE API SHALL responder 404 a `POST /simulate` sin publicar mensajes.
2. WHERE el contexto del Stack no define `simulateEnabled`, THE Stack SHALL deshabilitar `POST /simulate` por defecto.
3. WHERE el contexto del Stack define `simulateEnabled` como `true`, THE API SHALL atender `POST /simulate` según el spec `simulator`.
4. WHILE `POST /simulate` está deshabilitado, THE Panel SHALL ocultar los controles de simulación.
5. WHILE `POST /simulate` está deshabilitado, THE API SHALL informar `simulationEnabled: false` en la respuesta de `GET /stations`.
6. IF la API recibe una solicitud a `POST /simulate` con el Interruptor de Simulación en `false`, THEN THE API SHALL registrar el rechazo sin datos personales.

### Requirement 15: Coherencia del repositorio

**User Story:** Como desarrollador, quiero que steering, skills, scripts y documentación coincidan con el código, para que el agente y el equipo trabajen sobre información correcta.

#### Acceptance Criteria

1. THE Repositorio SHALL contener `scripts/probe-ideam.mjs` y el script `probe-ideam` en el `package.json` raíz.
2. THE skill de estaciones SHALL llamarse `agregar-estacion`, coincidir con el nombre citado en `structure.md` y usar el nombre "RiverDDoS".
3. THE skill de estaciones SHALL describir pasos que coinciden con los scripts y archivos existentes.
4. THE Repositorio SHALL versionar `.kiro/specs`, `.kiro/steering`, `.kiro/hooks` y `.kiro/skills`.
5. THE `.gitignore` SHALL excluir `node_modules/`, `dist/`, `cdk.out/` y los archivos `.env*`.
6. THE Repositorio SHALL NOT contener secretos, tokens ni identificadores de chat reales en archivos versionados.
7. THE README SHALL listar todos los comandos de desarrollo y de operación que existen en `package.json`.
8. THE Repositorio SHALL NOT contener referencias al nombre anterior "RíoVigía" ni a `riovigia`, salvo en la guía de migración `docs/despliegue-renombrado.md`.

### Requirement 16: Runbook de operación

**User Story:** Como operador, quiero una guía de despliegue y recuperación, para poder poner en marcha y reparar el sistema sin depender de quien lo construyó.

#### Acceptance Criteria

1. THE Repositorio SHALL incluir `docs/operacion.md` en español de Colombia.
2. THE `docs/operacion.md` SHALL describir el orden de la puesta en marcha: bootstrap de CDK, parámetros SSM, despliegue, registro del webhook y Prueba de Humo.
3. THE `docs/operacion.md` SHALL describir cómo activar y desactivar el Interruptor de Simulación.
4. THE `docs/operacion.md` SHALL describir cómo atender cada alarma operativa, incluida la inspección y el reenvío de mensajes de una DLQ.
5. THE `docs/operacion.md` SHALL describir cómo revertir un despliegue y cómo restaurar el Panel.
6. THE `docs/operacion.md` SHALL describir la rotación del token del bot y del secreto del webhook.
7. THE `docs/operacion.md` SHALL describir los costos esperados y la forma de apagar el scheduler de ingesta.
8. THE `docs/operacion.md` SHALL declarar las limitaciones del producto: dato no en tiempo real, sin río Tuluá, umbrales no oficiales y sin reemplazo de avisos oficiales.
