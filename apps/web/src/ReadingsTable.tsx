import { toTableRows, type ChartSeriesSet } from './model/chartData';
import { formatColombiaTime } from './model/time';

/** Alternativa accesible a la gráfica: mismos pares (hora, nivel) de las series visibles (Req 3.8). */
export function ReadingsTable({ series, caption }: { series: ChartSeriesSet; caption: string }) {
  const rows = toTableRows(series);
  return (
    <table className="tabla-lecturas">
      <caption>{caption}</caption>
      <thead>
        <tr>
          <th scope="col">Fuente</th>
          <th scope="col">Hora de Colombia</th>
          <th scope="col">Nivel (cm)</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={`${r.source}-${r.timestamp}`} className={r.source === 'simulation' ? 'fila-simulacion' : undefined}>
            <td>{r.label}</td>
            <td>{formatColombiaTime(r.timestamp)}</td>
            <td>{r.levelCm}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
