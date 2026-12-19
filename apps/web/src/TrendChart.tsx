import { COLOR_TOKENS } from './colorTokens';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { StationThresholds } from './api';
import { toChartSeries, SIMULATION_LABEL, type ReadingHistory } from './model/chartData';
import { formatColombiaTime } from './model/time';
import { ReadingsTable } from './ReadingsTable';

export const NO_READINGS_MESSAGE = 'Sin lecturas en las últimas 48 horas';

export interface TrendChartProps {
  history: ReadingHistory;
  stationName: string;
  /** Umbrales de referencia de la estación; si faltan, no se dibujan las líneas. */
  thresholds?: StationThresholds | undefined;
  /** Muestra la serie simulada, siempre rotulada "SIMULACIÓN" y con otro estilo. */
  showSimulation: boolean;
}

/** Gráfica de tendencia de 48 h con series separadas por fuente y tabla accesible (Req 3.1, 3.2, 3.4, 3.7, 3.8, 3.9). */
export function TrendChart({ history, stationName, thresholds, showSimulation }: TrendChartProps) {
  const series = toChartSeries(history, showSimulation);
  const hasIdeam = series.ideam.points.length > 0;
  const hasSimulation = (series.simulation?.points.length ?? 0) > 0;
  const caption = `Lecturas de ${stationName} en las últimas 48 horas`;
  return (
    <section className="tendencia" aria-label={`Tendencia de ${stationName}`}>
      {!hasIdeam && (
        <p role="status" className="sin-lecturas">
          {NO_READINGS_MESSAGE}
        </p>
      )}
      {(hasIdeam || hasSimulation) && (
        <div className="grafica" role="img" aria-label={`${caption}. Consulta la tabla para ver los valores.`}>
          <ResponsiveContainer width="100%" height={280}>
            <LineChart margin={{ top: 8, right: 16, bottom: 8, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis
                type="number"
                dataKey="timestamp"
                scale="time"
                domain={[history.from, history.to]}
                tickFormatter={(t: number) => formatColombiaTime(t)}
                tickCount={4}
                name="Hora"
              />
              <YAxis dataKey="levelCm" unit=" cm" name="Nivel" domain={['auto', 'auto']} />
              <Tooltip
                labelFormatter={(t) => formatColombiaTime(Number(t))}
                formatter={(v) => [`${String(v)} cm`, 'Nivel']}
              />
              <Legend />
              {thresholds && (
                <ReferenceLine
                  y={thresholds.vigilanciaCm}
                  stroke={COLOR_TOKENS.graficaVigilancia}
                  strokeDasharray="6 3"
                  label={{ value: `Vigilancia (${thresholds.vigilanciaCm} cm)`, position: 'insideTopLeft' }}
                />
              )}
              {thresholds && (
                <ReferenceLine
                  y={thresholds.alertaCm}
                  stroke={COLOR_TOKENS.graficaAlerta}
                  strokeDasharray="6 3"
                  label={{ value: `Alerta (${thresholds.alertaCm} cm)`, position: 'insideTopLeft' }}
                />
              )}
              <Line
                data={series.ideam.points}
                dataKey="levelCm"
                name={series.ideam.label}
                stroke={COLOR_TOKENS.graficaIdeam}
                strokeWidth={2}
                dot={{ r: 2 }}
                isAnimationActive={false}
              />
              {series.simulation && (
                <Line
                  data={series.simulation.points}
                  dataKey="levelCm"
                  name={SIMULATION_LABEL}
                  stroke={COLOR_TOKENS.graficaSimulacion}
                  strokeWidth={2}
                  strokeDasharray="2 4"
                  dot={{ r: 3, strokeDasharray: '' }}
                  isAnimationActive={false}
                />
              )}
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
      <ReadingsTable series={series} caption={caption} />
    </section>
  );
}
