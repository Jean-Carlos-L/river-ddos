# Estación "RIO FRIO" (2611700158): ubicación sobre el río Cauca

## Resumen

La estación del IDEAM llamada "RIO FRIO" (código `2611700158`) está sobre el **río Cauca**. "Río Frío" es solo el nombre de la estación. No hay un río Frío monitoreado por este proyecto.

## Fuente de la confirmación

| Dato | Valor |
|---|---|
| Fuente | Equipo del proyecto RiverDDoS |
| Fecha de registro | 2026-12-19 |
| Tipo de verificación | Confirmación del equipo, aún no contrastada con metadatos del IDEAM |

## Recomendación

Contrastar esta confirmación con los metadatos oficiales de la estación en el IDEAM (catálogo nacional de estaciones o ficha de la estación en datos.gov.co) cuando haya oportunidad. Si los metadatos indican otra corriente, actualizar `packages/domain/src/stations.ts` y los textos del producto.

## Cómo describir las estaciones en textos del producto

- Las estaciones de Riofrío y Bugalagrande están sobre el río Cauca.
- No escribir frases como "el río Frío" ni sugerir que se monitorea un río distinto del Cauca.
- Al mencionar el nombre de la estación, usar "estación Río Frío" o "estación RIO FRIO del IDEAM" y aclarar que está sobre el río Cauca.
- Mantener la restricción: no existe estación abierta del IDEAM sobre el río Tuluá y el sistema no lo cubre.

## Revisión de textos (tarea 1.2)

Revisado el 2026-12-19:

| Lugar | Resultado |
|---|---|
| `packages/domain/src/messages.ts` | Los mensajes de alerta hablan del "río Cauca". No mencionan un río Frío. Sin cambios. |
| `packages/domain/src/stations.ts` | Comentario de cabecera ya aclara que "Río Frío" es solo el nombre de la estación y que no hay estación en el río Tuluá. Sin cambios. |
| `docs/telegram-setup.md` | Solo usa "Riofrío" como municipio de ejemplo. Sin cambios. |
| README | No existe todavía. Al crearlo (tarea 8.3) aplicar los criterios de este documento. |
| UI (`apps/web/src/`) | No existe todavía. Al crearla (tareas 6.1 y 6.2) aplicar los criterios de este documento. |

Atribución de los datos: Instituto de Hidrología, Meteorología y Estudios Ambientales (IDEAM), datos abiertos en datos.gov.co, licencia CC BY-SA 4.0. Datos crudos, no validados.
