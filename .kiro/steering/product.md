---
inclusion: always
---

# Producto: RiverDDoS — Centro del Valle

## Propósito
Monitoreo de **tendencia** del río Cauca en el Centro del Valle (Tuluá, Bugalagrande, Riofrío, Andalucía, San Pedro) usando datos abiertos del IDEAM. El sistema evalúa cada estación con reglas de nivel y tendencia, envía alertas por Telegram a suscriptores por municipio, y expone un panel web con estado, frescura del dato y un simulador.

## Posicionamiento canónico
Usar exactamente este texto en README, UI y pitch:

> Monitoreo de tendencia del río Cauca con datos abiertos oficiales. Construimos el sistema completo de alertas y lo demostramos con simulación, listo para conectarse a fuentes de mayor frecuencia.

## Restricciones de producto — no negociables

Estas restricciones deben respetarse en código, mensajes, UI y documentación:

- **No es tiempo real.** Los datos abiertos del IDEAM llegan con hasta ~24 h de retraso. No usar lenguaje que implique inmediatez.
- **No cubre el río Tuluá.** No existe estación abierta del IDEAM en ese río. Las estaciones monitoreadas están sobre el río Cauca (Riofrío y Bugalagrande).
- **Umbrales no son oficiales.** Son de referencia del prototipo (percentiles históricos), no aprobados por autoridad competente.
- **No reemplaza avisos oficiales** del IDEAM ni de gestión del riesgo.
- **Simulación siempre etiquetada.** Todo dato simulado lleva `source: 'simulation'`, banner visible en el panel, y prefijo "SIMULACIÓN" en mensajes de Telegram. Nunca mezclar con datos reales.

## Idioma y tono
- Interfaz, mensajes de alerta y documentación en **español de Colombia**.
- Mensajes de alerta: cortos, sin jerga técnica, dirigidos a residentes no especializados.

## Atribución obligatoria
Incluir en toda presentación pública de datos:

> Instituto de Hidrología, Meteorología y Estudios Ambientales (IDEAM), datos abiertos en datos.gov.co, licencia CC BY-SA 4.0. Datos crudos, no validados.

## Fuera del alcance del MVP
No implementar: cuentas de usuario, integración con CVC, río Tuluá, pronóstico, WhatsApp, app móvil, múltiples ríos, Kubernetes.
