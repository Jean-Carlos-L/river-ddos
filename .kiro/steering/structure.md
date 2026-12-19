---
inclusion: always
---

# Estructura del repositorio

```
.kiro/              specs, steering, hooks, skills, settings — se sube al repo, NO se ignora
apps/web/           panel React (Vite): mapa Leaflet, gráficas Recharts, simulador
packages/domain/    lógica pura: tipos, reglas, simulador, mensajes, adaptadores de fuente, tests
services/src/       handlers Lambda — solo orquestación, sin lógica de negocio
  ingest/           descarga lecturas del IDEAM y las normaliza
  evaluate/         aplica reglas de dominio y persiste el estado de alerta
  notify/           envía mensajes Telegram a suscriptores por municipio
  telegram-bot/     webhook para comandos /suscribir y /cancelar
  api/              API Gateway HTTP: estado actual, suscriptores, /simulate
  common/           código compartido entre handlers (repositories.ts, etc.)
infra/              AWS CDK — un solo stack en infra/lib/river-ddos-stack.ts
fixtures/           respuestas guardadas del IDEAM para contingencia sin red
scripts/            probe-ideam.mjs, capture-fixtures.mjs
docs/               guías de trabajo
.github/workflows   CI/CD
```

## Reglas de ubicación

| Qué agregar | Dónde |
|---|---|
| Regla de nivel, tendencia o frescura | `packages/domain/src/rules/` |
| Nueva estación | `packages/domain/src/stations.ts` (ver skill `agregar-estacion`) |
| Adaptador para nueva fuente de datos | `packages/domain/src/sources/` y registrar en `services/src/ingest` |
| Acceso a DynamoDB | solo `services/src/common/repositories.ts` |
| Recurso o permiso de infraestructura | `infra/lib/river-ddos-stack.ts` |
| Componente de UI | `apps/web/src/` |

## Separación de capas

- **`packages/domain/`** no importa nada de AWS, Express ni I/O. Todas sus funciones son puras y deterministas; la hora se pasa por parámetro, nunca se llama a `Date.now()` internamente.
- **`services/`** orquesta: lee de DynamoDB/SQS, llama al dominio, escribe resultados, publica eventos en el bus `river-ddos`. No contiene lógica de negocio propia.
- **`infra/`** declara recursos CDK. Los permisos se otorgan con `grantRead*`/`grantWrite*`, nunca con políticas inline amplias.
- **`apps/web/`** consume solo la API (`services/src/api`). No accede directamente a DynamoDB ni a otros servicios AWS.

## Convenciones de archivos clave

- `packages/domain/src/stations.ts` — catálogo de estaciones; es la fuente de verdad para IDs, coordenadas y municipios.
- `packages/domain/src/sources/ideam.ts` — único lugar donde viven los nombres de columnas del IDEAM.
- `services/src/common/repositories.ts` — único punto de acceso a DynamoDB en toda la capa de servicios.
- `infra/lib/river-ddos-stack.ts` — stack CDK único; no crear stacks adicionales.
