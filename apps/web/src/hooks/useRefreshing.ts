import { useCallback, useEffect, useReducer, useRef } from 'react';
import { initialRefreshState, refreshReducer, type RefreshState } from '../model/refresh';

/**
 * Consulta con `AbortController`: al montar y, si `intervalMs` > 0, de forma periódica.
 * Al desmontar o cambiar `fetcher` cancela la solicitud en curso y el temporizador.
 */
export function useRefreshing<T>(
  fetcher: (signal: AbortSignal) => Promise<T>,
  intervalMs: number,
): { state: RefreshState<T>; retry: () => void } {
  const [state, dispatch] = useReducer(
    (s: RefreshState<T>, a: Parameters<typeof refreshReducer<T>>[1]) => refreshReducer(s, a),
    undefined,
    () => initialRefreshState<T>(),
  );
  const runRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    let disposed = false;

    const run = (): void => {
      clearTimeout(timer);
      controller?.abort();
      const own = new AbortController();
      controller = own;
      fetcher(own.signal)
        .then((data) => {
          if (!own.signal.aborted) dispatch({ type: 'success', data, at: Date.now() });
        })
        .catch(() => {
          if (!own.signal.aborted) dispatch({ type: 'failure' });
        })
        .finally(() => {
          if (!disposed && !own.signal.aborted && intervalMs > 0) timer = setTimeout(run, intervalMs);
        });
    };
    runRef.current = run;
    run();
    return () => {
      disposed = true;
      clearTimeout(timer);
      controller?.abort();
    };
  }, [fetcher, intervalMs]);

  const retry = useCallback(() => {
    dispatch({ type: 'retry' });
    runRef.current();
  }, []);
  return { state, retry };
}
