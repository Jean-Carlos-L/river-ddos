import { describe, expect, it } from 'vitest';
import type { StationThresholds } from '../types';
import { applyLevelRule } from './levelRule';

const thresholds: StationThresholds = {
  stationId: 'TEST',
  vigilanciaCm: 300,
  alertaCm: 500,
  riseLimitCm: 50,
};

describe('applyLevelRule', () => {
  it('devuelve normal por debajo del umbral de vigilancia', () => {
    expect(applyLevelRule(0, thresholds)).toBe('normal');
    expect(applyLevelRule(299, thresholds)).toBe('normal');
  });

  it('no escala con igualdad exacta al umbral de vigilancia', () => {
    expect(applyLevelRule(300, thresholds)).toBe('normal');
  });

  it('devuelve vigilancia justo por encima del umbral de vigilancia', () => {
    expect(applyLevelRule(301, thresholds)).toBe('vigilancia');
  });

  it('devuelve vigilancia entre ambos umbrales', () => {
    expect(applyLevelRule(400, thresholds)).toBe('vigilancia');
  });

  it('no escala con igualdad exacta al umbral de alerta', () => {
    expect(applyLevelRule(500, thresholds)).toBe('vigilancia');
  });

  it('devuelve alerta justo por encima del umbral de alerta', () => {
    expect(applyLevelRule(501, thresholds)).toBe('alerta');
  });

  it('devuelve alerta muy por encima del umbral de alerta', () => {
    expect(applyLevelRule(1500, thresholds)).toBe('alerta');
  });
});
