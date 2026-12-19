import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ReadingHistory } from './model/chartData';
import { NO_READINGS_MESSAGE, TrendChart } from './TrendChart';

const base: ReadingHistory = {
  stationId: 'x',
  from: 0,
  to: 172_800_000,
  ideam: { source: 'ideam', readings: [] },
  simulation: { source: 'simulation', readings: [] },
};
const thresholds = { vigilanciaCm: 209, alertaCm: 220 };

describe('TrendChart', () => {
  it('sin lecturas del IDEAM muestra el mensaje y no mezcla simulación', () => {
    const html = renderToStaticMarkup(
      <TrendChart history={base} stationName="Riofrío" thresholds={thresholds} showSimulation={false} />,
    );
    expect(html).toContain(NO_READINGS_MESSAGE);
    expect(html).not.toContain('SIMULACIÓN');
  });
  it('con lecturas muestra la tabla en hora de Colombia y rotula la simulación', () => {
    const history: ReadingHistory = {
      ...base,
      ideam: { source: 'ideam', readings: [{ timestamp: 3_600_000, levelCm: 150 }] },
      simulation: { source: 'simulation', readings: [{ timestamp: 7_200_000, levelCm: 230 }] },
    };
    const html = renderToStaticMarkup(
      <TrendChart history={history} stationName="Riofrío" thresholds={thresholds} showSimulation />,
    );
    expect(html).not.toContain(NO_READINGS_MESSAGE);
    expect(html).toContain('31/12/1969 20:00');
    expect(html).toContain('SIMULACIÓN');
    expect(html).toContain('fila-simulacion');
  });
});
