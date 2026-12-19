# Umbrales de referencia

> Generado por `scripts/compute-thresholds.mjs`. No editar a mano.

**Los umbrales son de referencia del prototipo, calculados con datos históricos del IDEAM. No son oficiales, no están aprobados por ninguna autoridad y no reemplazan los avisos oficiales del IDEAM ni de gestión del riesgo.**

Fecha de cálculo: 2026-12-19T21:05:10.436Z

## Método

- `vigilanciaCm` = P90 del nivel; `alertaCm` = P97 del nivel; `riseLimitCm` = P95 de la subida en 24 h (último menos más antiguo de la ventana, con cobertura ≥ 2 h, igual que la regla de tendencia). Percentil por rango más cercano.
- Se descartan lecturas con nivel > 2000 cm: las filas antiguas del IDEAM (2019–2021) están en cm aunque la unidad dice "mt".
- Se usa solo el último tramo continuo (huecos ≤ 30 días): el histórico tiene saltos de nivel entre periodos separados por huecos largos, y mezclarlos distorsiona los percentiles.
- "Umbral provisional" si el tramo cubre menos de 365 días y tiene menos de 1000 lecturas.

## Resultados

| Estación | Periodo usado | Días | Lecturas usadas | Vigilancia (cm) | Alerta (cm) | Subida 24 h (cm) | Estado |
|---|---|---|---|---|---|---|---|
| Río Frío (2611700158) | 2026-06-22 a 2026-12-18 | 179.1 | 3599 | 209 | 220 | 10 | calculado |
| Hacienda La Graciosa (2636700098) | 2025-07-20 a 2026-12-18 | 516.4 | 11378 | 49 | 54 | 6 | calculado |

## Detalle por estación

### Río Frío (2611700158)

- Filas descargadas: 22810; lecturas válidas tras el adaptador: 21592; plausibles: 7202; usadas: 3599.
- Rango de nivel usado: 156 a 250 cm; ventanas de subida evaluadas: 3585.
- Cobertura de 179.1 días (< 365): no incluye un ciclo anual completo; revisar al acumular más datos.
- 14390 lecturas > 2000 cm descartadas (unidad inconsistente).
- 3603 lecturas de tramos anteriores excluidas (huecos > 30 días).

### Hacienda La Graciosa (2636700098)

- Filas descargadas: 21318; lecturas válidas tras el adaptador: 20098; plausibles: 15096; usadas: 11378.
- Rango de nivel usado: 33 a 128 cm; ventanas de subida evaluadas: 11348.
- 5002 lecturas > 2000 cm descartadas (unidad inconsistente).
- 3718 lecturas de tramos anteriores excluidas (huecos > 30 días).

## Advertencias

- Datos crudos no validados: el IDEAM puede corregirlos o cambiar de referencia, y los percentiles cambiarían.
- Al calcular sobre un solo tramo reciente, los umbrales describen ese periodo y no una serie climática larga.

## Atribución

Instituto de Hidrología, Meteorología y Estudios Ambientales (IDEAM), datos abiertos en datos.gov.co, licencia CC BY-SA 4.0. Datos crudos, no validados.
