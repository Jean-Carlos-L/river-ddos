/**
 * Estado de la consulta de `GET /stations`. Función pura: sin React ni I/O;
 * la hora del éxito llega en la acción (nunca se llama a `Date.now()` aquí).
 */
export type RefreshState<T> =
  | { status: 'loading'; data?: undefined; lastSuccessAt?: undefined; refreshFailed: false }
  | { status: 'ready'; data: T; lastSuccessAt: number; refreshFailed: boolean }
  | { status: 'error'; data?: undefined; lastSuccessAt?: undefined; refreshFailed: false };

export type RefreshAction<T> =
  | { type: 'success'; data: T; at: number }
  | { type: 'failure' }
  /** Reintento manual tras un error inicial. */
  | { type: 'retry' };

export function initialRefreshState<T>(): RefreshState<T> {
  return { status: 'loading', refreshFailed: false };
}

export function refreshReducer<T>(
  state: RefreshState<T>,
  action: RefreshAction<T>,
): RefreshState<T> {
  switch (action.type) {
    case 'success':
      return { status: 'ready', data: action.data, lastSuccessAt: action.at, refreshFailed: false };
    case 'failure':
      // Falla periódica tras un éxito: conserva datos y marca el aviso.
      if (state.status === 'ready') return { ...state, refreshFailed: true };
      return { status: 'error', refreshFailed: false };
    case 'retry':
      // Con datos previos no se pierde la vista; solo el error inicial vuelve a cargar.
      return state.status === 'error' ? { status: 'loading', refreshFailed: false } : state;
  }
}
