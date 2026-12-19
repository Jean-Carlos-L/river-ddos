import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  formatCancelledMessage,
  formatHelpMessage,
  formatSubscribedMessage,
  formatUnsupportedMunicipioMessage,
  parseTelegramCommand,
  SUPPORTED_MUNICIPIOS,
} from './telegram';

describe('SUPPORTED_MUNICIPIOS', () => {
  it('sale del catálogo', () => {
    expect([...SUPPORTED_MUNICIPIOS].sort()).toEqual(
      ['Andalucía', 'Bugalagrande', 'Riofrío', 'San Pedro', 'Tuluá'].sort(),
    );
  });
});

describe('parseTelegramCommand', () => {
  it('suscribe con municipio válido', () => {
    expect(parseTelegramCommand('/suscribir Tuluá')).toEqual({ type: 'subscribe', municipio: 'Tuluá' });
  });

  it('ignora mayúsculas, tildes, espacios y sufijo @bot', () => {
    expect(parseTelegramCommand('  /SUSCRIBIR@RiverDdosBot   san   pedro ')).toEqual({
      type: 'subscribe',
      municipio: 'San Pedro',
    });
    expect(parseTelegramCommand('/suscribir andalucia')).toEqual({
      type: 'subscribe',
      municipio: 'Andalucía',
    });
  });

  it('indica error si falta el municipio', () => {
    expect(parseTelegramCommand('/suscribir')).toEqual({
      type: 'subscribe_error',
      reason: 'missing_municipio',
    });
    expect(parseTelegramCommand('/suscribir@bot   ')).toEqual({
      type: 'subscribe_error',
      reason: 'missing_municipio',
    });
  });

  it('indica error si el municipio no está soportado', () => {
    expect(parseTelegramCommand('/suscribir Cali')).toEqual({
      type: 'subscribe_error',
      reason: 'unsupported_municipio',
    });
  });

  it('reconoce /cancelar', () => {
    expect(parseTelegramCommand('/cancelar')).toEqual({ type: 'cancel' });
    expect(parseTelegramCommand('/Cancelar@MiBot')).toEqual({ type: 'cancel' });
  });

  it.each(['/start', '/ayuda', '/help', 'ayuda', 'Start', '/START@MiBot'])(
    'reconoce ayuda con %s',
    (text) => {
      expect(parseTelegramCommand(text)).toEqual({ type: 'help' });
    },
  );

  it.each(['', '   ', 'hola', '/otra', 'suscribir Tuluá', 'cancelar'])(
    'devuelve unknown para %j',
    (text) => {
      expect(parseTelegramCommand(text)).toEqual({ type: 'unknown' });
    },
  );

  /** **Validates: Requirements 5.2, 5.3** */
  it('propiedad: nunca lanza y solo suscribe a municipios soportados', () => {
    fc.assert(
      fc.property(fc.string(), (text) => {
        const r = parseTelegramCommand(text);
        if (r.type === 'subscribe') expect(SUPPORTED_MUNICIPIOS).toContain(r.municipio);
      }),
    );
  });
});

describe('mensajes', () => {
  it('la ayuda incluye los avisos del producto (Req 5.5)', () => {
    const msg = formatHelpMessage();
    expect(msg).toContain('no es un sistema en tiempo real');
    expect(msg).toContain('no son oficiales');
    expect(msg).toContain('no reemplaza los avisos oficiales');
    for (const m of SUPPORTED_MUNICIPIOS) expect(msg).toContain(m);
  });

  it('el error de municipio lista los soportados (Req 5.3)', () => {
    for (const reason of ['missing_municipio', 'unsupported_municipio'] as const) {
      const msg = formatUnsupportedMunicipioMessage(reason);
      for (const m of SUPPORTED_MUNICIPIOS) expect(msg).toContain(m);
    }
  });

  it('confirma suscripción y cancelación', () => {
    expect(formatSubscribedMessage('Tuluá')).toContain('Tuluá');
    expect(formatCancelledMessage()).toContain('Canceló');
  });
});
