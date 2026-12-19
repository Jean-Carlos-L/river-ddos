# Implementation Plan — Simulator

## Overview

Orden: dominio puro, API, verificación de punta a punta y panel web. Las tareas 2 y 3 requieren que `alert-engine-gaps` tenga hechas las tareas 4.3 y 5.1. La tarea 4 requiere la 6.1 o la crea (ver pregunta abierta 3 del diseño).

## Tasks

- [ ] 1. Dominio puro
  - [ ] 1.1 Crear `packages/domain/src/scenarios.ts` con `SCENARIOS`, `ScenarioId` y `buildScenario(id, stationId, now)`
    _Requirements: 1.1, 1.2, 1.3, 1.5, 1.6, 1.7, 1.8_
  - [ ] 1.2 Pruebas unitarias en `scenarios.test.ts`: valores de Río Frío, errores tipificados, pureza
    _Requirements: 1.7, 1.8, 7.2_
  - [ ] 1.3 Pruebas de propiedades en `scenarios.property.test.ts`: para todo el catálogo y toda `now`, orden, `source`, rango y estado esperado con `evaluateStation`
    _Requirements: 1.2, 1.4, 1.5, 1.6, 7.1_
  - [ ] 1.4 Crear `parseSimulationBody(body, now)` en `simulation.ts` que elige entre lectura manual y escenario, y rechaza ambos o ninguno; con pruebas
    _Requirements: 2.1, 2.2, 2.3, 2.4_
- [ ] 2. API
  - [ ] 2.1 `services/src/api/handler.ts`: usar `parseSimulationBody`, enviar un solo mensaje SQS con la serie y responder 202 con `readingsCount`
    _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7_
  - [ ] 2.2 `services/src/api/handler.test.ts`: dos caminos, 400 por ambigüedad, campos del cliente ignorados, nada publicado ante entrada inválida
    _Requirements: 7.3_
  - [ ] 2.3 Verificar que la respuesta de estado incluya `simulated.lastTimestamp` y que CORS permita el origen del panel
    _Requirements: 3.1_
- [ ] 3. Verificación de punta a punta
  - [ ] 3.1 Ampliar `services/src/integration/simulation.test.ts` con `subida-rapida`: `notify` envía "SIMULACIÓN" y el estado real queda intacto
    _Requirements: 7.4_
  - [ ] 3.2 Probar el orden `normal` → `subida-rapida` → `alerta` → `recuperacion` y que repetir el mismo escenario no genera segundo mensaje
    _Requirements: 3.3, 7.4_
- [ ] 4. Panel web
  - [ ] 4.1 Confirmar o crear el esqueleto de `apps/web` (Vite, React, Vitest, Testing Library, `VITE_API_URL`)
    _Requirements: 4.1_
  - [ ] 4.2 `useSimulation`: enviar, sondear cada 2 s hasta 30 s, cancelar al desmontar, tiempo de espera local de 5 s
    _Requirements: 3.2, 3.3, 4.4_
  - [ ] 4.3 `SimulatorPanel`, `ScenarioButtons`, `ManualLevelControl` con datos de `SCENARIOS`, `STATIONS` y `simulationLevelRange`
    _Requirements: 4.1, 4.2_
  - [ ] 4.4 `ConfirmSendDialog` con aviso de Telegram, foco gestionado y Escape
    _Requirements: 4.3, 4.7_
  - [ ] 4.5 `SimulationResult` y manejo de 400, 429 y 5xx en español
    _Requirements: 3.3, 3.4, 4.5_
  - [ ] 4.6 `TelegramPreview` con `formatAlertMessage` y `source: 'simulation'`
    _Requirements: 4.6, 6.4_
  - [ ] 4.7 `SimulationBanner`, etiqueta "SIMULACIÓN" en el estado simulado y acción para ocultar datos simulados
    _Requirements: 5.1, 5.2, 5.3, 5.4_
  - [ ] 4.8 Textos: posicionamiento canónico, atribución, aviso de umbrales de referencia; revisar que no haya lenguaje de inmediatez ni mención del río Tuluá como monitoreado
    _Requirements: 6.1, 6.2, 6.3_
  - [ ] 4.9 Pruebas de la pantalla: banner, confirmación previa, botones deshabilitados
    _Requirements: 7.5_
- [ ] 5. Cierre
  - [ ] 5.1 Ejecutar `npm test`, `npm run typecheck`, `npm run build:web`, `npm run synth`
  - [ ] 5.2 Documentar en `docs/` el guion de demostración: orden de escenarios y qué ve el suscriptor en cada paso
    _Requirements: 3.3, 6.2_
