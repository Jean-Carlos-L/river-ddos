import type { SourceStatus } from './api';
import { freshnessNotice } from './model/freshness';
import { formatColombiaTime } from './model/time';

const FRESHNESS_LABEL: Record<SourceStatus['dataFreshness'], string> = {
  fresh: 'Dato reciente',
  stale: 'Dato atrasado',
  unavailable: 'Sin datos',
};

/**
 * Frescura del dato: etiqueta de texto, hora de la última lectura (hora de Colombia)
 * y aviso cuando el dato es `stale` o `unavailable`.
 */
export function FreshnessBadge({
  freshness,
  lastTimestamp,
}: {
  freshness: SourceStatus['dataFreshness'];
  /** Marca de tiempo de la última lectura (ms). Se ignora si la Frescura es `unavailable`. */
  lastTimestamp: number | null;
}) {
  const notice = freshnessNotice(freshness);
  const time = lastTimestamp !== null ? formatColombiaTime(lastTimestamp) : '';
  return (
    <span className={`frescura frescura-${freshness}`}>
      <span className="frescura-etiqueta">Frescura: {FRESHNESS_LABEL[freshness]}</span>
      {time !== '' && (
        <span className="frescura-hora">
          {' '}
          · Última lectura: <time dateTime={new Date(lastTimestamp as number).toISOString()}>{time}</time> (hora de Colombia)
        </span>
      )}
      {notice !== '' && (
        <span className="frescura-aviso" role="note">
          {' '}
          {notice}
        </span>
      )}
    </span>
  );
}
