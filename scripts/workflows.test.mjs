// Prueba estática de los flujos de GitHub Actions (ci.yml y deploy.yml).
// Parsear con `yaml` también valida la sintaxis de ambos archivos.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const load = (name) => {
  const text = readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8');
  return { text, wf: parse(text) };
};
const ci = load('ci.yml');
const deploy = load('deploy.yml');

const steps = (wf) => Object.values(wf.jobs).flatMap((job) => job.steps ?? []);
const usesOf = (wf) => steps(wf).map((s) => s.uses).filter(Boolean);
const PINNED = /^[^@\s]+@(v\d+|[0-9a-f]{40})$/;

describe.each([
  ['ci.yml', ci],
  ['deploy.yml', deploy],
])('%s', (_name, { wf }) => {
  it('es YAML válido con jobs y pasos', () => {
    expect(Object.keys(wf.jobs).length).toBeGreaterThan(0);
    expect(steps(wf).length).toBeGreaterThan(0);
  });

  it('fija las acciones de terceros con etiqueta mayor o SHA (9.6)', () => {
    const uses = usesOf(wf);
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) expect(u, u).toMatch(PINNED);
  });
});

describe('ci.yml', () => {
  it('tiene permisos de solo lectura del contenido (9.5)', () => {
    expect(ci.wf.permissions).toEqual({ contents: 'read' });
    for (const job of Object.values(ci.wf.jobs)) {
      expect(job.permissions ?? ci.wf.permissions).toEqual({ contents: 'read' });
    }
  });

  it('no tiene acceso a credenciales de AWS (9.5)', () => {
    expect(JSON.stringify(ci.wf.permissions)).not.toContain('id-token');
    expect(usesOf(ci.wf).some((u) => u.startsWith('aws-actions/'))).toBe(false);
    expect(ci.text).not.toMatch(/secrets\./);
    expect(ci.text).not.toMatch(/role-to-assume/);
  });

  it('cancela ejecuciones anteriores de la misma rama (9.4)', () => {
    expect(ci.wf.concurrency['cancel-in-progress']).toBe(true);
    expect(ci.wf.concurrency.group).toContain('github.ref');
  });
});

describe('deploy.yml', () => {
  const job = Object.values(deploy.wf.jobs)[0];

  it('solo se dispara manualmente', () => {
    expect(Object.keys(deploy.wf.on)).toEqual(['workflow_dispatch']);
  });

  it('declara solo id-token: write y contents: read (10.7)', () => {
    expect(deploy.wf.permissions).toEqual({ 'id-token': 'write', contents: 'read' });
    expect(job.permissions ?? deploy.wf.permissions).toEqual(deploy.wf.permissions);
  });

  it('serializa despliegues sin cancelar el que está en curso (10.6)', () => {
    expect(deploy.wf.concurrency.group).toBeTruthy();
    expect(deploy.wf.concurrency['cancel-in-progress']).toBe(false);
  });

  it('requiere el entorno production (10.3)', () => {
    const env = job.environment;
    expect(typeof env === 'string' ? env : env?.name).toBe('production');
  });

  it('se autentica con OIDC y sin claves almacenadas (10.2)', () => {
    const auth = steps(deploy.wf).find((s) => s.uses?.startsWith('aws-actions/configure-aws-credentials@'));
    expect(auth).toBeDefined();
    expect(auth.with['role-to-assume']).toBeTruthy();
    expect(auth.with).not.toHaveProperty('aws-access-key-id');
    expect(auth.with).not.toHaveProperty('aws-secret-access-key');
    expect(deploy.text).not.toMatch(/AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY|secrets\.AWS/);
  });
});
