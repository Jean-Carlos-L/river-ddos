---
inclusion: always
---

# Stack y convenciones técnicas

## Stack

| Capa | Tecnologías |
|---|---|
| Lenguaje / runtime | TypeScript, Node.js 24 |
| Cómputo | AWS Lambda ×5: `ingest`, `evaluate`, `notify`, `telegram-bot`, `api` |
| Mensajería | EventBridge Scheduler, bus propio `river-ddos`, SQS + DLQ, SNS |
| Persistencia | DynamoDB |
| API | API Gateway HTTP, Lambda Function URL (webhook Telegram) |
| Frontend | React + Vite + Leaflet + Recharts, servido desde S3 + CloudFront |
| IaC | AWS CDK — un solo stack en `infra/lib/river-ddos-stack.ts` |
| CI/CD | GitHub Actions |
| Observabilidad | AWS Lambda Powertools (Logger, Metrics) + X-Ray |

## Reglas de arquitectura

- **Dominio puro.** `packages/domain/` no importa nada de AWS, Express ni I/O. Todas sus funciones son puras y deterministas; `Date.now()` nunca se llama internamente — la hora se recibe por parámetro.
- **Handlers = orquestación.** `services/` lee de DynamoDB/SQS, llama al dominio, escribe resultados y publica eventos en el bus. Sin lógica de negocio propia.
- **Adaptadores de fuente.** Toda fuente de datos externa se normaliza a `Reading` a través de un adaptador. Los nombres de columnas del IDEAM viven únicamente en `packages/domain/src/sources/ideam.ts`.
- **Simulación aislada.** Todo dato simulado lleva `source: 'simulation'` y viaja por la misma tubería que el real. Nunca mezclar con datos reales en la UI ni en Telegram.
- **Acceso a DynamoDB centralizado.** Solo `services/src/common/repositories.ts` accede a DynamoDB. Los handlers no construyen clientes ni expresiones de DynamoDB directamente.

## Convenciones de código

- **Idempotencia obligatoria.** SQS entrega al menos una vez. Usar escrituras condicionales en DynamoDB; las transiciones de estado son atómicas con `TransactWriteItems` condicionado al estado previo.
- **Tests junto al dominio.** Vitest, colocado junto al archivo que prueba. Toda regla nueva incluye su prueba.
- **Logs estructurados.** Usar Powertools Logger en todos los handlers. Sin datos personales en los logs.
- **TypeScript estricto.** No usar `any` ni `as unknown as X` sin justificación explícita en un comentario.

## Seguridad

- **Cero secretos en el repo.** El token del bot y el secreto del webhook viven en SSM Parameter Store (`SecureString`) bajo `/river-ddos/…`.
- **IAM de mínimo privilegio.** Permisos otorgados con `grantRead*` / `grantWrite*`; nunca con políticas inline amplias.
- **`/simulate` tiene límite de tasa** en API Gateway, porque el endpoint dispara alertas reales a suscriptores de Telegram.

## Comandos de desarrollo

```
npm test            # Vitest (dominio)
npm run typecheck   # tsc --noEmit
npm run build:web   # Vite build del panel
npm run synth       # CDK synth
npm run deploy      # CDK deploy
```
