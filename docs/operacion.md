# Operación de RiverDDoS

Guía para poner en marcha, vigilar y reparar el sistema sin depender de quien lo construyó. Los nombres de recursos salen de `infra/lib/river-ddos-stack.ts`, `infra/lib/table-schema.ts` y `infra/bin/river-ddos.ts`. Si cambias el stack, vuelve a verificarlos.

Datos fijos:

- Stack de CloudFormation: `RiverDdosStack`.
- Los comandos de `scripts/` leen las URLs de las salidas del stack. Define `STACK_NAME=RiverDdosStack` (y la región con `AWS_REGION`) antes de ejecutarlos.
- Nunca pegues tokens ni secretos en el repo, en un chat ni en un ticket.

## Puesta en marcha

Sigue este orden. Los comandos los ejecutas tú, con tus credenciales de AWS.

### 1. Bootstrap de CDK

Se hace una sola vez por cuenta y región:

```zsh
cd infra
npx cdk bootstrap aws://<ID_DE_CUENTA>/<REGIÓN>
```

### 2. Parámetros SSM

El stack solo referencia estos parámetros; no los crea. Deben existir como `SecureString` **antes** del despliegue:

| Parámetro | Contenido |
|---|---|
| `/river-ddos/telegram-bot-token` | Token del bot que entrega @BotFather |
| `/river-ddos/webhook-secret` | Cadena aleatoria que Telegram envía en cada llamada al webhook |

```zsh
aws ssm put-parameter --name /river-ddos/telegram-bot-token \
  --type SecureString --value "<TOKEN_DEL_BOT>"
aws ssm put-parameter --name /river-ddos/webhook-secret \
  --type SecureString --value "$(openssl rand -hex 32)"
```

Ver también `docs/telegram-setup.md`.

### 3. Despliegue

Desde la raíz del repositorio:

```zsh
npm ci
npm run deploy
```

`npm run deploy` construye el panel (`build:web`) y ejecuta `cdk deploy`. Si falta el build del panel, la síntesis falla con un mensaje claro. Opcionalmente, para recibir las alarmas por correo, despliega con el contexto `alertEmail` (ver [Atención de alarmas](#atención-de-alarmas-y-reenvío-de-dlq)). El flujo `.github/workflows/deploy.yml` hace lo mismo desde GitHub Actions con OIDC (ver `docs/oidc-despliegue.md`).

Al terminar, el stack publica estas salidas: `TelegramWebhookUrl`, `ApiUrl`, `PanelUrl`, `PanelBucketName` y `DistributionId`.

### 4. Registro del webhook

```zsh
STACK_NAME=RiverDdosStack npm run set-webhook
```

El script lee el token y el secreto desde SSM (con descifrado), toma la URL de la salida `TelegramWebhookUrl`, llama a `setWebhook` y comprueba con `getWebhookInfo` que la URL quedó registrada. No recibe secretos por argumentos. Es idempotente: repetirlo deja el mismo webhook. Repítelo siempre que cambie la URL de la Function URL o el secreto.

### 5. Prueba de Humo

```zsh
STACK_NAME=RiverDdosStack npm run smoke
```

Comprueba el panel, la API (estaciones e historial) y que el webhook rechaza una llamada sin secreto. No llama a `POST /simulate` ni envía mensajes a suscriptores. Termina con código distinto de cero si algo falla; cada llamada espera 10 s como máximo.

## Interruptor de simulación

`POST /simulate` está **apagado por defecto**. Lo controla el contexto de CDK `simulateEnabled`, que el stack traduce a la variable de entorno `SIMULATE_ENABLED` de la Lambda `river-ddos-api`. Solo el booleano `true` o la cadena `'true'` lo activan.

Activarlo:

```zsh
npm run build:web
cd infra
npx cdk deploy -c simulateEnabled=true --require-approval never
```

Desactivarlo (vuelve al valor por defecto):

```zsh
npm run build:web
cd infra
npx cdk deploy -c simulateEnabled=false --require-approval never
```

Con el interruptor apagado, `POST /simulate` responde `404` con `{"message":"No disponible"}`. La Prueba de Humo comprueba que no existe una ruta de simulación que envíe datos.

Precauciones:

- La simulación viaja por la misma tubería que el dato real, y **puede enviar mensajes de Telegram a suscriptores reales**. Esos mensajes llevan el prefijo "SIMULACIÓN" y el dato lleva `source: 'simulation'`.
- La ruta tiene límite de tasa en API Gateway (por defecto 2 solicitudes por segundo, ráfaga de 5).
- Activa el interruptor solo para demostraciones y apágalo al terminar. Cada cambio requiere un despliegue.
- Un despliegue sin `-c simulateEnabled=true` apaga el interruptor, aunque antes estuviera encendido.

## Atención de alarmas y reenvío de DLQ

Todas las alarmas publican en el tópico SNS `river-ddos-operational-alerts`. Para recibir correo, despliega con `-c alertEmail=<correo>` y confirma la suscripción que llega a la bandeja. El tablero `river-ddos-operations` en CloudWatch muestra la profundidad de las colas, los errores de las Lambdas y los cambios de estado (`StateChanged`, separados entre datos reales y simulación).

Las alarmas no tratan la ausencia de datos como incumplimiento.

| Alarma | Cuándo se activa | Qué hacer |
|---|---|---|
| `river-ddos-EvaluationDlq-messages` | Hay 1 o más mensajes en `river-ddos-evaluation-dlq` | Inspeccionar la DLQ, revisar los logs de `river-ddos-evaluate`, corregir y reenviar (ver abajo) |
| `river-ddos-NotifyDlq-messages` | Hay 1 o más mensajes en `river-ddos-notify-dlq` | Igual, con `river-ddos-notify` y `river-ddos-notify-dlq` |
| `river-ddos-Ingest-errors` | La Lambda `river-ddos-ingest` falla en 2 períodos seguidos de 5 min | Ver logs. Si la causa es el IDEAM sin respuesta, la Lambda usa los fixtures de `fixtures/` y registra la métrica `FixtureFallback`. Esperar a la siguiente ejecución horaria o invocarla a mano |
| `river-ddos-Evaluate-errors` | Ídem para `river-ddos-evaluate` | Ver logs. Los mensajes fallidos se reintentan 3 veces y luego pasan a la DLQ de evaluación |
| `river-ddos-Notify-errors` | Ídem para `river-ddos-notify` | Ver logs. Causas típicas: token inválido o Telegram caído. Los mensajes pasan a la DLQ de notificación tras 3 intentos |
| `river-ddos-TelegramBot-errors` | Ídem para `river-ddos-telegram-bot` | Ver logs. Comprobar los parámetros SSM y volver a ejecutar `npm run set-webhook` |
| `river-ddos-Api-errors` | Ídem para `river-ddos-api` | Ver logs y ejecutar `npm run smoke` |
| `river-ddos-notification-failed` | Una o más métricas `NotificationFailed` en 5 min | Un envío a Telegram falló. Revisar logs de `river-ddos-notify`. Si un suscriptor bloqueó el bot, es esperado |
| `river-ddos-outbox-oldest-pending-age` | El evento pendiente más viejo del outbox supera 15 min, en 2 períodos seguidos | Ver logs de `river-ddos-evaluate`. El schedule `river-ddos-outbox-relay` (cada 5 min) republica los pendientes. Si el bus o la tabla fallan, corregir y esperar al siguiente relay |

Para ver los logs de una Lambda:

```zsh
aws logs tail /aws/lambda/river-ddos-<nombre> --since 1h
```

Los logs no incluyen datos personales. No pegues identificadores de chat en tickets.

### Inspección de una DLQ

Colas: `river-ddos-evaluation-dlq` y `river-ddos-notify-dlq`. Los mensajes se conservan 14 días.

```zsh
# Cuántos mensajes hay
aws sqs get-queue-attributes \
  --queue-url "$(aws sqs get-queue-url --queue-name river-ddos-notify-dlq --query QueueUrl --output text)" \
  --attribute-names ApproximateNumberOfMessages

# Ver un mensaje sin consumirlo de forma definitiva (vuelve a ser visible tras el tiempo de visibilidad)
aws sqs receive-message \
  --queue-url "<URL_DE_LA_DLQ>" --max-number-of-messages 1 --visibility-timeout 30
```

### Reenvío de mensajes de una DLQ

1. Corrige la causa (por ejemplo, un token inválido o un error de código ya desplegado). Si reenvías sin corregir, el mensaje vuelve a la DLQ.
2. En la consola de SQS, abre la DLQ y elige **Start DLQ redrive** hacia la cola de origen (`river-ddos-evaluation-queue` o `river-ddos-notify-queue`).
3. O por CLI, con el ARN de la DLQ:

```zsh
aws sqs start-message-move-task --source-arn "<ARN_DE_LA_DLQ>"
```

4. Comprueba que la DLQ queda vacía y que la alarma vuelve a `OK`.

Es seguro reenviar: `evaluate` y `notify` son idempotentes (escrituras condicionales en DynamoDB y deduplicación de eventos), así que un mensaje repetido no duplica el estado ni el aviso. Si un mensaje es irrecuperable, purga la DLQ solo después de revisarlo.

## Reversión del despliegue y restauración del panel

### Revertir un despliegue

El flujo de despliegue no tiene reversión automática. Para volver a una versión anterior:

1. Identifica el último commit bueno: `git log --oneline`.
2. Crea una rama o usa `git switch --detach <commit>`. No reescribas el historial compartido.
3. Reconstruye y despliega:

```zsh
npm ci
npm run deploy
```

4. Ejecuta `STACK_NAME=RiverDdosStack npm run smoke`.

Si CloudFormation falla a mitad de camino, vuelve solo al último estado bueno (`UPDATE_ROLLBACK_COMPLETE`). Si queda en `UPDATE_ROLLBACK_FAILED`, usa **Continue update rollback** en la consola de CloudFormation, omitiendo solo los recursos que indique el error.

Ten en cuenta:

- La tabla `river-ddos-table` y el bucket del panel tienen política `RETAIN`: no se borran al destruir el stack ni al revertir. La tabla tiene recuperación a un punto en el tiempo (PITR) activa.
- Cambiar el nombre de un recurso lo reemplaza. Ver `docs/despliegue-renombrado.md`.
- Si cambia la Function URL del webhook, ejecuta de nuevo `npm run set-webhook`.

### Restaurar el panel

El bucket del panel (salida `PanelBucketName`) es privado, se sirve solo por CloudFront y **no tiene versionado**. El panel se restaura reconstruyéndolo, no recuperando versiones del bucket:

```zsh
git switch --detach <commit_bueno>
npm ci
npm run build:web
npm run deploy
```

El despliegue publica el build en el bucket en tres pasadas (`assets/*` con caché de 1 año, el resto con 60 s, y `config.json` con la URL de la API) e invalida la caché de CloudFront con `/*`. Si el panel sigue mostrando la versión anterior, invalida a mano:

```zsh
aws cloudfront create-invalidation --distribution-id "<DistributionId>" --paths "/*"
```

Si el panel carga pero no muestra datos, revisa `config.json` en la raíz del panel: debe contener la `apiUrl` actual (salida `ApiUrl`).

## Rotación del token y del secreto

### Token del bot

1. En @BotFather, ejecuta `/revoke` para el bot. Telegram entrega un token nuevo y el anterior deja de funcionar.
2. Guarda el token nuevo en SSM:

```zsh
aws ssm put-parameter --name /river-ddos/telegram-bot-token \
  --type SecureString --value "<TOKEN_NUEVO>" --overwrite
```

3. Registra de nuevo el webhook (el token cambió, así que Telegram lo pierde): `STACK_NAME=RiverDdosStack npm run set-webhook`.
4. Las Lambdas `river-ddos-notify` y `river-ddos-telegram-bot` leen el parámetro en ejecución. Si siguen usando el valor anterior por caché, espera unos minutos o fuerza un arranque en frío con un despliegue.
5. Ejecuta `STACK_NAME=RiverDdosStack npm run smoke`.

### Secreto del webhook

1. Genera y guarda un valor nuevo:

```zsh
aws ssm put-parameter --name /river-ddos/webhook-secret \
  --type SecureString --value "$(openssl rand -hex 32)" --overwrite
```

2. Ejecuta `STACK_NAME=RiverDdosStack npm run set-webhook` para que Telegram envíe el secreto nuevo.
3. Entre el paso 1 y el 2, el webhook rechaza las llamadas de Telegram (401). Telegram reintenta, pero hazlo seguido.
4. Ejecuta `STACK_NAME=RiverDdosStack npm run smoke`.

Si un token se filtró, rota primero el token y luego el secreto. Revisa que el repositorio no tenga el valor filtrado.

## Costos y apagado del scheduler de ingesta

### Costos esperados

El sistema es serverless y de bajo tráfico, así que el costo mensual esperado es de unos pocos dólares o menos. Es una estimación, no una factura. Revisa Cost Explorer con los precios de tu región. Lo que más pesa:

| Concepto | Detalle |
|---|---|
| Lambdas (×5) | Ingesta horaria (`river-ddos-ingest-hourly`, cada 1 h) y relay del outbox cada 5 min. El resto se ejecuta bajo demanda |
| DynamoDB | `river-ddos-table`, pago por solicitud, con PITR activo (cobra por almacenamiento) |
| CloudWatch | Logs, 9 alarmas, el tablero `river-ddos-operations` y las métricas propias del espacio `RiverDDoS` |
| X-Ray | Trazas activas en las 5 Lambdas |
| CloudFront, S3, API Gateway | Tráfico del panel y de la API |
| SQS, SNS, EventBridge, KMS | Volumen bajo; la clave KMS del tópico de alertas tiene un costo fijo mensual |
| SSM | Parámetros estándar, sin costo adicional |

Para controlar el gasto, crea un presupuesto de AWS Budgets con aviso por correo.

### Apagar el scheduler de ingesta

El schedule `river-ddos-ingest-hourly` (cada 1 hora) invoca a `river-ddos-ingest`. Apagarlo detiene la captura de datos nuevos; el panel y el bot siguen funcionando con el último dato guardado, y su frescura se verá cada vez más vieja.

Apagar:

```zsh
aws scheduler get-schedule --name river-ddos-ingest-hourly
```

Copia de esa salida el `ScheduleExpression`, el `FlexibleTimeWindow` y el `Target`, y ejecuta:

```zsh
aws scheduler update-schedule --name river-ddos-ingest-hourly \
  --state DISABLED \
  --schedule-expression "<ScheduleExpression>" \
  --flexible-time-window "<FlexibleTimeWindow>" \
  --target "<Target>"
```

Para reanudar, repite el comando con `--state ENABLED`. También puedes hacerlo desde la consola de EventBridge Scheduler.

Un cambio manual de estado se pierde en el siguiente `npm run deploy`, que lo deja otra vez habilitado. Para un apagado permanente, quita la llamada a `scheduleIngest` en `infra/lib/river-ddos-stack.ts` y despliega.

El schedule `river-ddos-outbox-relay` es un respaldo de `evaluate`; no lo apagues salvo que detengas todo el sistema.

## Limitaciones del producto

Estas limitaciones aplican a la interfaz, a los mensajes y a la documentación:

- **No es tiempo real.** Los datos abiertos del IDEAM llegan con hasta ~24 h de retraso. El sistema monitorea la tendencia, no la inmediatez.
- **No cubre el río Tuluá.** No existe una estación abierta del IDEAM en ese río. Las estaciones monitoreadas están sobre el río Cauca (Riofrío y Bugalagrande).
- **Los umbrales no son oficiales.** Son umbrales de referencia del prototipo, calculados con percentiles históricos, y ninguna autoridad competente los aprobó (ver `docs/umbrales.md`).
- **No reemplaza los avisos oficiales** del IDEAM ni de las entidades de gestión del riesgo. Ante una emergencia, sigue sus indicaciones.
- **La simulación está siempre etiquetada.** Todo dato simulado lleva `source: 'simulation'`, un banner visible en el panel y el prefijo "SIMULACIÓN" en Telegram. No se mezcla con datos reales.

Atribución de datos: Instituto de Hidrología, Meteorología y Estudios Ambientales (IDEAM), datos abiertos en datos.gov.co, licencia CC BY-SA 4.0. Datos crudos, no validados.
