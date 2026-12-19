# Implementation Plan — Alert Engine Gaps

## Overview

Orden: investigación y datos base, dominio puro, persistencia y outbox, handlers, infraestructura, UI, verificación y documentación.

## Tasks

- [x] 1. Investigación y datos de referencia
  - [x] 1.1 Documentar en `stations.ts` que la estación "RIO FRIO" está sobre el río Cauca
    _Requirements: 7.1_
  - [x] 1.2 Revisar README, UI y mensajes para que no sugieran un río Frío distinto y registrar la fuente de la confirmación en `docs/`
    _Requirements: 7.2, 7.3, 7.4_
  - [x] 1.3 Ejecutar `scripts/capture-fixtures.mjs`, reemplazar fixtures sintéticos y actualizar pruebas dependientes
    _Requirements: 8.1, 8.2, 8.3, 8.4_
  - [x] 1.4 Crear `scripts/compute-thresholds.mjs`, generar `docs/umbrales.md` y actualizar `stations.ts`
    _Requirements: 6.1, 6.2, 6.3, 6.5, 6.6_

- [x] 2. Dominio puro
  - [x] 2.1 `packages/domain/src/simulation.ts`: `parseSimulationRequest(body, now)` con errores tipificados y pruebas
    _Requirements: 1.2, 1.3_
  - [x] 2.2 `resolveRecipientMunicipios(station)` en el dominio, con prueba de propiedades
    _Requirements: 3.1, 3.4_
  - [x] 2.3 `packages/domain/src/telegram.ts`: `parseTelegramCommand(text)` y mensaje de ayuda con avisos del producto
    _Requirements: 5.2, 5.3, 5.4, 5.5_
  - [x] 2.4 Ajustar mensaje de alerta para incluir nombre y ubicación de la estación
    _Requirements: 3.7_

- [x] 3. Persistencia (`repositories.ts`)
  - [x] 3.1 Añadir outbox: `putStateChangeWithOutbox` (TransactWriteItems), `listPendingOutbox`, `markOutboxPublished`
    _Requirements: 4.1, 4.2, 4.4, 4.6_
  - [x] 3.2 Añadir `claimDelivery(eventId, chatId)` con escritura condicional
    _Requirements: 3.3, 3.5_
  - [x] 3.3 Añadir suscripciones: `subscribe`, `unsubscribeChat`, `listSubscribers(municipio)`
    _Requirements: 5.2, 5.4_
  - [x] 3.4 Pruebas de integración con DynamoDB Local para 3.1 a 3.3
    _Requirements: 9.1, 9.2, 9.3_

- [x] 4. Handlers
  - [x] 4.1 `evaluate`: usar la transacción con outbox y publicar vía relay; reintento de pendientes
    _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5_
  - [x] 4.2 `notify`: expandir por `notifyMunicipios`, deduplicar por chat, reclamar entrega por `eventId`+`chatId`
    _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6_
  - [x] 4.3 `api`: implementar `POST /simulate` y estado con campos real/simulado separados
    _Requirements: 1.1, 1.2, 1.3, 1.5, 1.6, 2.3_
  - [x] 4.4 `telegram-bot`: validar secreto, `/suscribir`, `/cancelar`, lectura de SSM
    _Requirements: 5.1, 5.2, 5.3, 5.4, 5.6, 5.7_

- [x] 5. Infraestructura (`river-ddos-stack.ts`)
  - [x] 5.1 Throttling de `POST /simulate` y `grantSendMessages` para `api`
    _Requirements: 1.4, 1.7_
  - [x] 5.2 Scheduler del relay de outbox y métrica de antigüedad con alarma
    _Requirements: 4.5, 4.7_
  - [x] 5.3 Permisos `grantRead*`/`grantWrite*` y parámetros SSM para el bot
    _Requirements: 5.6_

- [x] 6. Panel web
  - [x] 6.1 Banner de simulación y separación de series real/simulada
    _Requirements: 2.4_
  - [x] 6.2 Textos con posicionamiento canónico, atribución y avisos sobre umbrales
    _Requirements: 6.4, 10.3_

- [x] 7. Verificación
  - [x] 7.1 Prueba de integración `POST /simulate` → SQS → evaluate → bus → notify con aislamiento real/simulación
    _Requirements: 2.1, 2.2, 2.5_
  - [x] 7.2 Prueba de fallo de publicación: el evento se recupera en el reintento
    _Requirements: 4.3, 4.4_
  - [x] 7.3 Job de CI con DynamoDB Local
    _Requirements: 9.4_
  - [x] 7.4 Ejecutar `npm test`, `npm run typecheck`, `npm run build:web`, `npm run synth`

- [x] 8. Nombre oficial y documentación
  - [x] 8.1 Renombrar `riovigia` a `river-ddos` en código, infraestructura, steering, hook y paquetes
    _Requirements: 10.1, 10.2, 10.3_
  - [x] 8.2 Corregir en `alert-engine/design.md` la regla de tendencia (último menos más antiguo)
    _Requirements: 10.4_
  - [x] 8.3 Alinear README con el posicionamiento canónico y la atribución
    _Requirements: 10.5_
  - [x] 8.4 Antes de desplegar sobre un stack existente, respaldar datos y planificar el reemplazo de recursos
    _Requirements: 10.6_

- [ ] 9. Integración con Telegram
  - [x] 9.1 Crear `scripts/telegram-test.mjs` (`chat-id`, `send`) y `docs/telegram-setup.md`; ignorar `.env.*`
    _Requirements: 11.1, 11.2, 11.3, 11.4, 11.6_
  - [~] 9.2 Crear los parámetros SSM del token y del secreto, y probar `send` con el `CHAT_ID` real
    _Requirements: 11.2, 11.3_
  - [x] 9.3 Verificar en `notify` el registro de códigos 400/401/403 sin token ni `chatId` y la métrica `NotificationFailed`
    _Requirements: 11.5_
