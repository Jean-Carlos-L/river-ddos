/**
 * Configuración de tiempo de ejecución del panel.
 * - Desarrollo: `VITE_API_URL` (ver `.env.local`).
 * - Producción: `/config.json` publicado por el despliegue (`{ "apiUrl": "https://…" }`).
 */
export interface RuntimeConfig {
  apiUrl: string;
}

let cached: Promise<RuntimeConfig> | undefined;

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

async function readConfig(fetchFn: typeof fetch): Promise<RuntimeConfig> {
  if (import.meta.env.DEV) {
    const fromEnv = import.meta.env['VITE_API_URL'] as string | undefined;
    return { apiUrl: stripTrailingSlash(fromEnv ?? '') };
  }
  const res = await fetchFn('/config.json', { cache: 'no-store' });
  if (!res.ok) throw new Error('No se pudo cargar la configuración del panel.');
  const data = (await res.json()) as { apiUrl?: unknown };
  if (typeof data.apiUrl !== 'string' || data.apiUrl === '') {
    throw new Error('La configuración del panel no incluye la URL de la API.');
  }
  return { apiUrl: stripTrailingSlash(data.apiUrl) };
}

/** Devuelve la configuración; la consulta se hace una sola vez y se reutiliza. */
export function loadConfig(fetchFn: typeof fetch = fetch): Promise<RuntimeConfig> {
  if (!cached) {
    cached = readConfig(fetchFn).catch((err: unknown) => {
      cached = undefined;
      throw err;
    });
  }
  return cached;
}

/** Solo para pruebas. */
export function resetConfigCache(): void {
  cached = undefined;
}
