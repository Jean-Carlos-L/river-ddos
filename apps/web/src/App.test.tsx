// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import indexHtml from '../index.html?raw';
import { App } from './App';
import type { ReadingHistory, StationStatus, StationsResponse } from './api';
import { ATRIBUCION, AVISOS, ESTADOS } from './texts';

const NOW = Date.UTC(2025, 0, 15, 12, 0, 0);

const STATION: StationStatus = {
  stationId: 'ideam-riofrio',
  name: 'Río Frío',
  municipio: 'Riofrío',
  latitude: 4.15,
  longitude: -76.29,
  thresholds: { vigilanciaCm: 300, alertaCm: 400 },
  real: {
    source: 'ideam',
    state: 'vigilancia',
    levelCm: 321,
    lastTimestamp: NOW - 3_600_000,
    dataFreshness: 'fresh',
    updatedAt: NOW,
  },
  simulated: null,
};

const HISTORY: ReadingHistory = {
  stationId: STATION.stationId,
  from: NOW - 48 * 3_600_000,
  to: NOW,
  ideam: { source: 'ideam', readings: [{ timestamp: NOW - 3_600_000, levelCm: 321 }] },
  simulation: { source: 'simulation', readings: [] },
};

function stationsBody(simulationEnabled: boolean): StationsResponse {
  return { stations: [STATION], simulationEnabled };
}

function json(body: unknown, ok = true): Response {
  return { ok, status: ok ? 200 : 500, json: () => Promise.resolve(body) } as Response;
}

/** fetch simulado: `/stations` lo resuelve `onStations`; el historial responde siempre. */
function mockFetch(onStations: (signal: AbortSignal | undefined) => Promise<Response>) {
  const fn = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/stations')) return onStations(init?.signal ?? undefined);
    if (url.includes('/readings')) return Promise.resolve(json(HISTORY));
    return Promise.reject(new Error(`URL inesperada: ${url}`));
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}

const stationsCalls = (fn: ReturnType<typeof mockFetch>) =>
  fn.mock.calls.filter(([u]) => String(u).endsWith('/stations'));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('App: carga, error y reintento (Req. 5.1, 5.2, 3.5, 3.6)', () => {
  it('muestra el indicador de carga en lugar del mapa y la lista', () => {
    mockFetch(() => new Promise<Response>(() => undefined));
    render(<App />);
    expect(screen.getByText(ESTADOS.cargandoEstaciones)).toBeTruthy();
    expect(screen.queryByLabelText('Mapa de estaciones del río Cauca')).toBeNull();
    expect(screen.queryByText('Estaciones')).toBeNull();
  });

  it('muestra error en español con botón Reintentar y recupera al reintentar', async () => {
    let attempt = 0;
    const fn = mockFetch(() =>
      ++attempt === 1 ? Promise.resolve(json({}, false)) : Promise.resolve(json(stationsBody(false))),
    );
    render(<App />);
    const alert = await screen.findByText(ESTADOS.errorEstaciones);
    expect(alert).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ESTADOS.reintentar }));
    expect(await screen.findByText('Estaciones')).toBeTruthy();
    expect(screen.queryByText(ESTADOS.errorEstaciones)).toBeNull();
    expect(stationsCalls(fn)).toHaveLength(2);
  });

  it('error del historial: mensaje y reintento (Req. 3.6)', async () => {
    let historyAttempt = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/stations')) return Promise.resolve(json(stationsBody(false)));
        return Promise.resolve(++historyAttempt === 1 ? json({}, false) : json(HISTORY));
      }),
    );
    render(<App />);
    expect(await screen.findByText(ESTADOS.errorHistorial)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ESTADOS.reintentar }));
    await vi.waitFor(() => expect(screen.queryByText(ESTADOS.errorHistorial)).toBeNull());
    expect(historyAttempt).toBe(2);
  });
});

describe('App: popup, avisos y atribución (Req. 2.4, 4.4, 4.5, 4.6)', () => {
  beforeEach(() => {
    mockFetch(() => Promise.resolve(json(stationsBody(false))));
  });

  it('al seleccionar el marcador muestra nombre, municipio, nivel, estado y frescura', async () => {
    render(<App />);
    await screen.findByText('Estaciones');
    const marker = await screen.findByTitle('Río Frío, Riofrío: Vigilancia');
    fireEvent.click(marker);
    const popup = document.querySelector<HTMLElement>('.leaflet-popup-content');
    expect(popup).not.toBeNull();
    const text = popup!.textContent ?? '';
    expect(text).toContain('Río Frío');
    expect(text).toContain('Riofrío');
    expect(text).toContain('321 cm');
    expect(text).toContain('Vigilancia');
    expect(text).toContain('Reciente');
  });

  it('muestra los avisos permanentes y la atribución del IDEAM', async () => {
    render(<App />);
    await screen.findByText('Estaciones');
    const footer = screen.getByRole('contentinfo');
    for (const a of AVISOS) expect(within(footer).getByText(a)).toBeTruthy();
    expect(within(footer).getByText(ATRIBUCION)).toBeTruthy();
    // También en la vista de datos (mapa y detalle).
    expect(screen.getAllByText(ATRIBUCION).length).toBeGreaterThanOrEqual(3);
  });

  it('muestra los avisos aun mientras carga', () => {
    mockFetch(() => new Promise<Response>(() => undefined));
    render(<App />);
    expect(screen.getByText(AVISOS[0])).toBeTruthy();
    expect(screen.getByText(AVISOS[2])).toBeTruthy();
  });
});

describe('App: regiones aria-live (Req. 6.5)', () => {
  it('la carga se anuncia en una región polite', () => {
    mockFetch(() => new Promise<Response>(() => undefined));
    render(<App />);
    const region = screen.getByText(ESTADOS.cargandoEstaciones).closest('[aria-live]');
    expect(region?.getAttribute('aria-live')).toBe('polite');
    expect(region?.getAttribute('role')).toBe('status');
  });

  it('el error se anuncia en una región assertive', async () => {
    mockFetch(() => Promise.resolve(json({}, false)));
    render(<App />);
    const region = (await screen.findByText(ESTADOS.errorEstaciones)).closest('[aria-live]');
    expect(region?.getAttribute('aria-live')).toBe('assertive');
    expect(region?.getAttribute('role')).toBe('alert');
  });
});

describe('index.html (Req. 6.4)', () => {
  it('declara lang="es-CO"', () => {
    expect(indexHtml).toMatch(/<html[^>]*\blang="es-CO"/);
  });
});

describe('App: actualización periódica y cancelación (Req. 5.3, 5.6)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(NOW);
  });

  it('vuelve a consultar /stations cada 10 minutos, no antes', async () => {
    const fn = mockFetch(() => Promise.resolve(json(stationsBody(false))));
    render(<App />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(stationsCalls(fn)).toHaveLength(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000 - 1);
    });
    expect(stationsCalls(fn)).toHaveLength(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(stationsCalls(fn)).toHaveLength(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    });
    expect(stationsCalls(fn)).toHaveLength(3);
  });

  it('una falla periódica conserva los datos y avisa (Req. 5.5)', async () => {
    let n = 0;
    mockFetch(() => (++n === 1 ? Promise.resolve(json(stationsBody(false))) : Promise.resolve(json({}, false))));
    render(<App />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    });
    expect(screen.getByText(/No pudimos actualizar los datos/)).toBeTruthy();
    expect(screen.getByText('Estaciones')).toBeTruthy();
  });

  it('al desmontar aborta la solicitud en curso y detiene el temporizador', async () => {
    const signals: AbortSignal[] = [];
    const fn = mockFetch((signal) => {
      if (signal) signals.push(signal);
      return new Promise<Response>(() => undefined);
    });
    const { unmount } = render(<App />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(signals).toHaveLength(1);
    expect(signals[0]!.aborted).toBe(false);
    unmount();
    expect(signals[0]!.aborted).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30 * 60 * 1000);
    });
    expect(stationsCalls(fn)).toHaveLength(1);
  });

  it('al desmontar con el temporizador armado no hay nuevas consultas', async () => {
    const fn = mockFetch(() => Promise.resolve(json(stationsBody(false))));
    const { unmount } = render(<App />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30 * 60 * 1000);
    });
    expect(stationsCalls(fn)).toHaveLength(1);
  });
});

describe('App: controles de simulación (Req. 14.4)', () => {
  it('los oculta con simulationEnabled false', async () => {
    mockFetch(() => Promise.resolve(json(stationsBody(false))));
    render(<App />);
    await screen.findByText('Estaciones');
    expect(screen.queryByRole('form', { name: 'Simulador' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Simular' })).toBeNull();
  });

  it('los muestra con simulationEnabled true', async () => {
    mockFetch(() => Promise.resolve(json(stationsBody(true))));
    render(<App />);
    expect(await screen.findByRole('button', { name: 'Simular' })).toBeTruthy();
  });
});
