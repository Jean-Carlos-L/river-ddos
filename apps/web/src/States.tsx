import type { ReactNode } from 'react';
import { ESTADOS } from './texts';

/** Región `aria-live` que anuncia cambios de estado (Req. 6.5). Se mantiene montada y cambia su contenido. */
export function LiveRegion({
  children,
  assertive = false,
  className,
}: {
  children?: ReactNode;
  assertive?: boolean;
  className?: string;
}) {
  return (
    <div
      role={assertive ? 'alert' : 'status'}
      aria-live={assertive ? 'assertive' : 'polite'}
      aria-atomic="true"
      className={className}
    >
      {children}
    </div>
  );
}

/** Indicador de carga (Req. 3.5, 5.1). */
export function LoadingState({ message = ESTADOS.cargando }: { message?: string }) {
  return (
    <LiveRegion className="estado estado-carga">
      <span className="spinner" aria-hidden="true" />
      <span>{message}</span>
    </LiveRegion>
  );
}

/** Mensaje de error en español con botón "Reintentar" (Req. 3.6, 5.2). */
export function ErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <LiveRegion assertive className="estado estado-error">
      <p>{message}</p>
      <button type="button" onClick={onRetry}>
        {ESTADOS.reintentar}
      </button>
    </LiveRegion>
  );
}
