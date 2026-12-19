# Despliegue tras el renombrado a `river-ddos`

Procedimiento para desplegar sobre un stack que ya existe con los nombres anteriores (prefijo previo al renombrado, ver `.kiro/specs/alert-engine-gaps/design.md`, D8). Cubre el requisito 10.6.

Este documento solo describe pasos. Los comandos son para que los ejecutes tú, con tus credenciales, cuando llegue el momento. Nada de lo que hay aquí se ejecutó contra AWS.

Los nombres de abajo salen de `infra/lib/river-ddos-stack.ts`, `infra/lib/table-schema.ts` y `infra/bin/river-ddos.ts`. Si cambias el stack, vuelve a verificarlos.

## 1. Por qué hay que planificar

Las Lambdas, colas, bus, tabla y demás recursos tienen nombre físico fijo (`functionName`, `queueName`, `eventBusName`, `tableName`). En CloudFormation, cambiar el nombre de un recurso lo **reemplaza**: crea el nuevo y, al terminar, elimina el viejo según su política de eliminación. Con eso:

- La tabla tiene `removalPolicy: RETAIN`. La tabla vieja queda viva con sus datos, pero la nueva nace **vacía**. Los suscriptores no se copian solos.
- Colas, bus, funciones y reglas se borran. Los mensajes que haya en las colas viejas se pierden.
- La Function URL del webhook cambia, así que Telegram sigue llamando a la URL vieja hasta que la reapuntes (sección 6).
- La URL de la API HTTP también cambia (si el panel la usa, hay que actualizar su configuración).

## 2. Comprobar si ya hay un stack desplegado (solo lectura)

Primero decide si lo necesitas, sin ejecutar nada contra AWS:

1. Pregunta en el equipo o revisa el historial del repo/CI: ¿alguna vez se corrió `npm run deploy` o el workflow de despliegue en `.github/workflows`? Si nunca, no hay nada que migrar: salta a la sección 5 y despliega normal.
2. Revisa en la consola de AWS CloudFormation (modo lectura) de la cuenta y región de destino. Hay dos casos:
   - **Mismo nombre de stack (`RiverDdosStack`)**: el despliegue será un reemplazo de recursos dentro del stack. Aplica todo este documento.
   - **Stack con otro nombre** (el que usaba el prefijo anterior): CDK creará un stack nuevo y el viejo seguirá intacto. No hay reemplazo, pero sí hay que migrar suscriptores y reapuntar el webhook. El stack viejo se elimina al final (sección 8).
3. Alternativa por CLI, igualmente de solo lectura (usa un perfil con permisos de lectura):

   ```zsh
   aws cloudformation list-stacks \
     --stack-status-filter CREATE_COMPLETE UPDATE_COMPLETE UPDATE_ROLLBACK_COMPLETE \
     --query "StackSummaries[].StackName"
   aws dynamodb list-tables
   ```

   Busca la tabla `river-ddos-table` (nombre nuevo) y una tabla equivalente con el nombre anterior.
4. Para ver el cambio exacto antes de tocar nada, usa `cdk diff` desde `infra/` (compara contra lo desplegado, no modifica). Las líneas `[-/+]` o `replace` marcan recursos reemplazados.

Si el diff no muestra reemplazos, el nombre físico ya coincide y no hace falta migrar nada.

## 3. Recursos que se reemplazan

Nombres nuevos según el stack. Todos pasan a `river-ddos…`; el nombre anterior depende del prefijo con que se haya desplegado.

| Recurso | Nombre nuevo | Qué ocurre al reemplazar |
|---|---|---|
| Tabla DynamoDB | `river-ddos-table` (`pk`, `sk`, TTL `ttl`, PITR activo) | Se crea vacía. La vieja queda retenida (`RETAIN`). Migrar suscriptores. |
| Cola de evaluación | `river-ddos-evaluation-queue` | Se borra la vieja; se pierden mensajes pendientes. |
| DLQ de evaluación | `river-ddos-evaluation-dlq` | Ídem. Revisar que esté vacía antes. |
| Cola de notificación | `river-ddos-notify-queue` | Ídem. |
| DLQ de notificación | `river-ddos-notify-dlq` | Ídem. |
| Bus de eventos | `river-ddos` | Se borra el viejo. |
| Regla del bus | `river-ddos-station-state-changed` | Se recrea en el bus nuevo y apunta a `notify-queue`. |
| Lambda | `river-ddos-ingest` | Reemplazo. |
| Lambda | `river-ddos-evaluate` | Reemplazo. Su mapeo de eventos SQS se recrea. |
| Lambda | `river-ddos-notify` | Reemplazo. Su mapeo de eventos SQS se recrea. |
| Lambda | `river-ddos-telegram-bot` | Reemplazo. **Cambia la Function URL** (salida `TelegramWebhookUrl`). |
| Lambda | `river-ddos-api` | Reemplazo. |
| API HTTP | `river-ddos-api` | Nueva URL. Actualizar el panel si la tiene fija. |
| Schedule | `river-ddos-ingest-hourly`, `river-ddos-outbox-relay` | Se recrean. |
| Alarma | `river-ddos-outbox-oldest-pending-age` | Se recrea. |
| Grupos de logs | `/aws/lambda/river-ddos-*` | Nuevos. Los logs viejos quedan en los grupos anteriores. |

Parámetros SSM (`/river-ddos/telegram-bot-token` y `/river-ddos/webhook-secret`): el stack solo los referencia, no los crea ni los reemplaza. Pero si antes vivían bajo otro prefijo, hay que crearlos bajo el nuevo (sección 4).

Mientras dure el cambio no habrá ingesta ni alertas. Elige un momento sin alerta activa en las estaciones. Recuerda que los datos del IDEAM llegan con hasta ~24 h de retraso: una ventana corta sin ingesta no hace perder lecturas, la siguiente ejecución horaria recupera lo publicado.

## 4. Antes de desplegar

### 4.1 Respaldar la tabla vieja

Reemplaza `${TABLA_VIEJA}` por el nombre real de la tabla actual (confírmalo en el paso 2).

1. Respaldo on-demand (rápido, queda en AWS Backup/DynamoDB):

   ```zsh
   aws dynamodb create-backup \
     --table-name "${TABLA_VIEJA}" \
     --backup-name "pre-renombrado-$(date +%Y%m%d-%H%M)"
   aws dynamodb describe-backup --backup-arn "<BackupArn devuelto>" \
     --query "BackupDescription.BackupDetails.BackupStatus"   # debe ser AVAILABLE
   ```

2. Exportación a S3 como copia legible (requiere PITR, que el stack ya activa; usa un bucket tuyo y privado):

   ```zsh
   aws dynamodb export-table-to-point-in-time \
     --table-arn "arn:aws:dynamodb:<region>:<cuenta>:table/${TABLA_VIEJA}" \
     --s3-bucket "<bucket-privado>" --s3-prefix "respaldos/pre-renombrado" \
     --export-format DYNAMODB_JSON
   ```

3. Copia local de lo que de verdad importa: los suscriptores. El resto de los ítems (estados de estación, deduplicación `PROCESSED_EVENT#`, reclamos `DELIVERY#`) se regenera con la tubería o expira por TTL. Los suscriptores viven en dos tipos de ítem (`services/src/common/repositories.ts`):

   - `pk = MUNICIPALITY#<municipio>`, `sk = SUB#<chatId>`
   - `pk = CHAT#<chatId>`, `sk = MUNICIPALITY#<municipio>` (ítem inverso)

   ```zsh
   aws dynamodb scan --table-name "${TABLA_VIEJA}" \
     --filter-expression "begins_with(pk, :m) OR begins_with(pk, :c)" \
     --expression-attribute-values '{":m":{"S":"MUNICIPALITY#"},":c":{"S":"CHAT#"}}' \
     > suscriptores-respaldo.json
   ```

   El archivo contiene chat IDs de personas. No lo subas al repo ni lo pegues en chats o tickets; bórralo cuando termine la migración. Guárdalo fuera del repo.

4. Revisa que las DLQ viejas estén vacías (o guarda su contenido) y que las colas no tengan mensajes pendientes, para saber qué se pierde.

### 4.2 Crear los SecureString nuevos

El stack solo los referencia, así que deben existir **antes** de `npm run deploy`. Si ya existen con esos nombres, no los recrees: el valor actual sigue siendo válido.

```zsh
read -s "BOT_TOKEN?Token del bot: " && export BOT_TOKEN
aws ssm put-parameter --name /river-ddos/telegram-bot-token \
  --type SecureString --value "$BOT_TOKEN" --overwrite
aws ssm put-parameter --name /river-ddos/webhook-secret \
  --type SecureString --value "$(openssl rand -hex 32)" --overwrite
unset BOT_TOKEN
```

El secreto generado con `openssl rand -hex 32` cumple lo que Telegram acepta para `secret_token` (1 a 256 caracteres de `A-Z a-z 0-9 _ -`). Nunca escribas el token ni el secreto en el repo, en el historial del shell ni en logs. Más detalle en `docs/telegram-setup.md`.

Verifica que existan sin mostrar el valor:

```zsh
aws ssm describe-parameters \
  --parameter-filters "Key=Name,Option=BeginsWith,Values=/river-ddos/" \
  --query "Parameters[].[Name,Type]"
```

Debe listar los dos como `SecureString`.

### 4.3 Verificaciones locales

```zsh
npm test
npm run typecheck
npm run synth
```

## 5. Orden de pasos

1. Confirmar con la sección 2 qué existe y en qué stack.
2. Respaldar (4.1): backup on-demand, exportación a S3 y copia de suscriptores.
3. Crear los SecureString (4.2).
4. Ejecutar `npm test`, `npm run typecheck` y `npm run synth` (4.3).
5. Revisar `cdk diff` y comparar contra la tabla de la sección 3. Si aparece algo que no está ahí, detenerse.
6. Desplegar: `npm run deploy`. Anotar la salida `TelegramWebhookUrl` y la URL de la API.
7. Migrar suscriptores a la tabla nueva (sección 6.1).
8. Reapuntar el webhook (sección 6.2).
9. Verificar (sección 7).
10. Limpiar lo viejo (sección 8), solo tras verificar.

## 6. Después de desplegar

### 6.1 Migrar suscriptores

La tabla nueva `river-ddos-table` nace vacía. Copia a ella los ítems de `suscriptores-respaldo.json` con `put-item` o `batch-write-item` (máximo 25 ítems por lote), usando el valor de `Items` del respaldo. Es idempotente: volver a escribir el mismo ítem no duplica nada.

Si el respaldo del ítem tiene su estructura DynamoDB JSON (como lo devuelve `scan`), no hay que transformarla. Revisa el resultado:

```zsh
aws dynamodb scan --table-name river-ddos-table --select COUNT \
  --filter-expression "begins_with(pk, :m)" \
  --expression-attribute-values '{":m":{"S":"MUNICIPALITY#"}}'
```

El conteo debe coincidir con el del respaldo.

Si prefieres una tabla completa en vez de copiar solo suscriptores, `restore-table-from-backup` crea siempre una tabla **nueva** con otro nombre (no puede restaurar sobre una existente), así que igual habría que copiar ítems.

### 6.2 Reapuntar el webhook de Telegram

La Function URL de `river-ddos-telegram-bot` es nueva. Telegram debe llamarla con el mismo `secret_token` que el handler lee de `/river-ddos/webhook-secret`; si no coincide, el handler responde 401 (`services/src/telegram-bot/handler.ts`).

```zsh
read -s "BOT_TOKEN?Token del bot: " && export BOT_TOKEN
WEBHOOK_URL="<valor de la salida TelegramWebhookUrl>"
WEBHOOK_SECRET="$(aws ssm get-parameter --name /river-ddos/webhook-secret \
  --with-decryption --query Parameter.Value --output text)"

# El token va por stdin (-K -) para que no aparezca en la lista de procesos.
curl -sS -K - <<EOF
url = "https://api.telegram.org/bot${BOT_TOKEN}/setWebhook"
data-urlencode = "url=${WEBHOOK_URL}"
data-urlencode = "secret_token=${WEBHOOK_SECRET}"
EOF

unset BOT_TOKEN WEBHOOK_SECRET
```

Respuesta esperada: `{"ok":true,"result":true,...}`. Para comprobar (sin imprimir el token) usa `getWebhookInfo` y revisa que `url` sea la nueva y que `last_error_message` esté vacío. No pegues la salida completa en tickets si incluye la URL.

## 7. Verificación

- `river-ddos-ingest` se ejecuta en el siguiente ciclo horario (o invócalo a mano) y deja estados en `river-ddos-table`.
- `getWebhookInfo` apunta a la URL nueva y sin errores.
- Enviar `/suscribir` al bot responde correctamente y crea el ítem `SUB#`.
- `POST /simulate` (con su límite de tasa) produce un mensaje que empieza con "SIMULACIÓN". Recuerda que dispara mensajes reales a suscriptores: avisa antes.
- La alarma `river-ddos-outbox-oldest-pending-age` está en `OK` y las DLQ nuevas están vacías.
- El panel abre contra la URL nueva de la API.

## 8. Limpieza

Hazla solo cuando la sección 7 esté completa y haya pasado al menos un ciclo normal de ingesta.

- Tabla vieja: queda retenida por `RETAIN`. Elimínala manualmente cuando tengas certeza de que los suscriptores están en la tabla nueva. Conserva el respaldo on-demand el tiempo que decidas.
- Si el stack viejo tenía otro nombre, elimínalo después (`cdk destroy` o consola). La tabla vieja seguirá retenida.
- Parámetros SSM viejos, si había otro prefijo.
- Archivo `suscriptores-respaldo.json` y la exportación en S3, que contienen chat IDs.

## 9. Reversión

- **Falla durante el despliegue.** CloudFormation revierte solo (`UPDATE_ROLLBACK_COMPLETE`) y los recursos viejos siguen en pie. No hay datos que recuperar. Corrige y reintenta. Si el stack queda en `UPDATE_ROLLBACK_FAILED`, usa `continue-update-rollback` desde la consola, no borres el stack a mano.
- **Despliegue exitoso, pero algo funciona mal.** Prefiere corregir hacia adelante. Volver al commit anterior intentaría crear de nuevo una tabla con el nombre viejo, que sigue ocupado por la tabla retenida, y fallaría. Para volver de verdad al nombre viejo habría que importar la tabla retenida al stack (`cdk import`) o eliminarla y restaurarla desde el respaldo, lo que obliga a repetir esta migración al revés. Por eso la tabla vieja no se borra hasta terminar la verificación.
- **Webhook roto.** Vuelve a ejecutar `setWebhook` (6.2) con la URL y el secreto correctos. Mientras tanto Telegram reintenta las actualizaciones pendientes durante un tiempo limitado.
- **Suscriptores faltantes.** Vuelve a cargar `suscriptores-respaldo.json` (6.1) o restaura el respaldo on-demand a una tabla temporal y copia de ahí los ítems.
- **Si el stack viejo tenía otro nombre**, sigue desplegado hasta que lo elimines, así que la reversión consiste en volver a apuntar el webhook a su Function URL.

## Recordatorio de alcance

Los datos del IDEAM no son en tiempo real y los umbrales son de referencia del prototipo. Ningún paso de este procedimiento cambia eso ni sustituye los avisos oficiales del IDEAM o de gestión del riesgo.
