/**
 * Carga de fixtures de contingencia (respuestas guardadas del IDEAM) cuando Socrata falla.
 * `FIXTURES_DIR` permite apuntar a otra carpeta al empaquetar la Lambda.
 */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export const FIXTURE_FILE = 'ideam-bdmn-sqnh.json';

function fixturesDir(): string {
  return process.env['FIXTURES_DIR'] ?? fileURLToPath(new URL('../../../fixtures/', import.meta.url));
}

/** Devuelve las filas crudas guardadas, sin validar (la validación la hace el adaptador). */
export async function loadFixtureRows(): Promise<unknown[]> {
  const text = await readFile(`${fixturesDir().replace(/\/?$/, '/')}${FIXTURE_FILE}`, 'utf8');
  const parsed: unknown = JSON.parse(text);
  if (!Array.isArray(parsed)) throw new Error('El fixture del IDEAM debe ser un arreglo JSON');
  return parsed;
}
