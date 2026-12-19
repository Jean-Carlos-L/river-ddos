# Notificaciones por Telegram: configuración y prueba

Las alertas llegan después de que el IDEAM publica el dato (hasta ~24 h de retraso). Telegram entrega el mensaje de inmediato, pero el sistema no es de tiempo real.

Nunca pegues el `BOT_TOKEN` en el repo, en un chat ni en un ticket. Si se filtra, revócalo en @BotFather con `/revoke`.

## 1. Obtener el CHAT_ID

1. En Telegram, abre tu bot y envía `/start` (o cualquier texto).
2. En tu terminal (`read -s` no deja el token en el historial):

   ```zsh
   read -s "BOT_TOKEN?Token: " && export BOT_TOKEN
   node scripts/telegram-test.mjs chat-id
   ```

3. La salida muestra `CHAT_ID=123456789 (private)`. Para un grupo, agrega el bot al grupo, escribe un mensaje y repite; el id de grupo es negativo.

## 2. Probar el envío directo

```zsh
export CHAT_ID=123456789
node scripts/telegram-test.mjs send
```

Debes recibir "SIMULACIÓN: mensaje de prueba…". Errores comunes: `401` token inválido, `400 chat not found` el chat nunca escribió al bot, `403` el usuario bloqueó al bot.

## 3. Guardar el token en AWS (producción)

El stack lee el token de SSM Parameter Store, no de variables de entorno de la Lambda.

```zsh
aws ssm put-parameter --name /river-ddos/telegram-bot-token \
  --type SecureString --value "$BOT_TOKEN" --overwrite
aws ssm put-parameter --name /river-ddos/webhook-secret \
  --type SecureString --value "$(openssl rand -hex 32)" --overwrite
unset BOT_TOKEN
```

Crea los parámetros antes de `npm run deploy`: el stack solo los referencia. La Lambda `notify` recibe permiso de lectura con `grantRead`.

## 4. Registrar tu chat como suscriptor

El bot (`/suscribir`) aún es un placeholder. Mientras tanto, crea la suscripción a mano. Cambia `123456789` por tu CHAT_ID y `Riofrío` por el municipio (la tabla es `river-ddos-table`):

```zsh
aws dynamodb put-item --table-name river-ddos-table --item '{
  "pk": {"S": "MUNICIPALITY#Riofrío"},
  "sk": {"S": "SUB#123456789"},
  "chatId": {"S": "123456789"},
  "municipio": {"S": "Riofrío"},
  "createdAt": {"N": "1700000000000"}
}'
```

## 5. Probar la tubería completa

Cuando `POST /simulate` esté implementado (spec `alert-engine-gaps`), envía una lectura simulada por encima del umbral de alerta. Debes recibir un mensaje con prefijo "SIMULACIÓN". Revisa los logs de `river-ddos-notify` en CloudWatch y la métrica `NotificationFailed` del namespace `RiverDDoS`.

## Desarrollo local

Para pruebas locales usa `export BOT_TOKEN` en tu sesión de terminal o un archivo `.env.local`. Verifica que `.env*` esté en `.gitignore`.
