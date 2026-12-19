import { describe, expect, it } from 'vitest';
import type { Reading, StationThresholds } from '../types';
import { applyTrendRule } from './trendRule';

const HOUR_MS = 60 * 60 * 1000;
const NOW = Date.UTC(2025, 0, 15, 12, 0, 0);

const thresholds: StationThresholds = {
  stationId: 'TEST',
  vigilanciaCm: 300,
  alertaCm: 400,
  riseLimitCm: 50,
};

function reading(hoursAgo: number, levelCm: number): Reading {
  return {
    stationId: 'TEST',
    sensorId: 'S1',
    timestamp: NOW - hoursAgo * HOUR_MS,
    levelCm,
    source: 'ideam',
  };
}

describe('applyTrendRule', () => {
  it('devuelve vigilancia con una serie de 24 h cuya subida supera el límite (Req 4.2)', () => {
    const readings = [reading(24, 100), reading(12, 130), reading(0, 160)];
    expect(applyTrendRule(readings, thresholds, NOW)).toBe('vigilancia');
  });

  it('calcula la subida como más reciente − más antiguo, sin importar el orden de entrada', () => {
    const readings = [reading(0, 160), reading(24, 100), reading(12, 130)];
    expect(applyTrendRule(readings, thresholds, NOW)).toBe('vigilancia');
  });

  it('no usa el máximo intermedio: un pico que luego baja no cuenta como subida', () => {
    const readings = [reading(24, 100), reading(12, 250), reading(0, 120)];
    expect(applyTrendRule(readings, thresholds, NOW)).toBe('normal');
  });

  it('ignora lecturas fuera de la ventana de 24 h', () => {
    const readings = [reading(30, 0), reading(24, 100), reading(0, 120)];
    expect(applyTrendRule(readings, thresholds, NOW)).toBe('normal');
  });

  it('devuelve null si la serie cubre menos de 2 horas (Req 4.5)', () => {
    const readings = [reading(1.5, 100), reading(0, 400)];
    expect(applyTrendRule(readings, thresholds, NOW)).toBeNull();
  });

  it('devuelve null con una sola lectura o con la serie vacía', () => {
    expect(applyTrendRule([reading(0, 500)], thresholds, NOW)).toBeNull();
    expect(applyTrendRule([], thresholds, NOW)).toBeNull();
  });

  it('aplica la regla cuando la cobertura es exactamente 2 horas', () => {
    const readings = [reading(2, 100), reading(0, 200)];
    expect(applyTrendRule(readings, thresholds, NOW)).toBe('vigilancia');
  });

  it('no escala cuando la subida es igual al límite (Req 4.4)', () => {
    const readings = [reading(24, 100), reading(0, 150)];
    expect(applyTrendRule(readings, thresholds, NOW)).toBe('normal');
  });

  it('escala cuando la subida supera el límite por 1 cm', () => {
    const readings = [reading(24, 100), reading(0, 151)];
    expect(applyTrendRule(readings, thresholds, NOW)).toBe('vigilancia');
  });
});
