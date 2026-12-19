# RiverDDoS — Centro del Valle

> Monitoreo de tendencia del río Cauca con datos abiertos oficiales. Construimos el sistema completo de alertas y lo demostramos con simulación, listo para conectarse a fuentes de mayor frecuencia.

El sistema evalúa cada estación con reglas de nivel y tendencia, envía alertas por Telegram a suscriptores por municipio (Tuluá, Bugalagrande, Riofrío, Andalucía, San Pedro) y expone un panel web con el estado, la frescura del dato y un simulador.

## Restricciones

- **No es tiempo real.** Los datos abiertos del IDEAM llegan con hasta ~24 h de retraso.
- **No cubre el río Tuluá.** No existe una estación abierta del IDEAM en ese río.
- **Umbrales no oficiales.** Son de referencia del prototipo (percentiles históricos) y no están aprobados por ninguna autoridad.
- **No reemplaza los avisos oficiales** del IDEAM ni de gestión del riesgo.
- **Simulación etiquetada.** Todo dato simulado lleva `source: 'simulation'`, un banner visible en el panel y el prefijo "SIMULACIÓN" en los mensajes de Telegram. Nunca se mezcla con datos reales.

## Estaciones

Las estaciones de Riofrío y Bugalagrande están sobre el río Cauca. "RIO FRIO" es solo el nombre de la estación del IDEAM (`2611700158`). Ver [docs/estacion-rio-frio.md](docs/estacion-rio-frio.md).

## Comandos de desarrollo

### Raíz (`package.json`)
```
npm test                   # Vitest (dominio y pruebas del repo)
npm run typecheck          # tsc --noEmit en todos los workspaces
npm run build:web          # Vite build del panel
npm run synth              # CDK synth
npm run deploy             # build del panel + CDK deploy
npm run probe-ideam        # sondea la API del IDEAM (scripts/probe-ideam.mjs)
npm run capture-fixtures   # guarda respuestas del IDEAM en fixtures/
npm run compute-thresholds # calcula umbrales de referencia (percentiles)
npm run smoke              # prueba de humo (scripts/smoke-test.mjs)
npm run set-webhook        # registra el webhook de Telegram
```

### Workspaces
```
# apps/web
npm run dev --workspace apps/web        # servidor de desarrollo Vite
npm run build --workspace apps/web      # Vite build
npm run typecheck --workspace apps/web  # tsc --noEmit
npm run test --workspace apps/web       # Vitest del panel

# infra
npm run synth --workspace infra         # cdk synth
npm run deploy --workspace infra        # cdk deploy --require-approval never
npm run typecheck --workspace infra     # tsc --noEmit

# packages/domain y services
npm run typecheck --workspace packages/domain
npm run typecheck --workspace services
```

## Documentación

- [Configuración de Telegram](docs/telegram-setup.md)
- [Umbrales de referencia](docs/umbrales.md)
- [Estación Río Frío](docs/estacion-rio-frio.md)

## Atribución

Instituto de Hidrología, Meteorología y Estudios Ambientales (IDEAM), datos abiertos en datos.gov.co, licencia CC BY-SA 4.0. Datos crudos, no validados.
