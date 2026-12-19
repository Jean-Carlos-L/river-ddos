import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ErrorState, LoadingState } from './States';
import { ESTADOS } from './texts';

describe('LoadingState / ErrorState', () => {
  it('LoadingState es una región aria-live polite con texto en español', () => {
    const html = renderToStaticMarkup(<LoadingState message={ESTADOS.cargandoEstaciones} />);
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('Cargando estaciones…');
  });

  it('ErrorState es una región aria-live assertive con botón Reintentar', () => {
    const html = renderToStaticMarkup(<ErrorState message={ESTADOS.errorEstaciones} onRetry={() => {}} />);
    expect(html).toContain('role="alert"');
    expect(html).toContain('aria-live="assertive"');
    expect(html).toContain('<button type="button">Reintentar</button>');
    expect(html).toContain('No pudimos cargar las estaciones');
  });
});
