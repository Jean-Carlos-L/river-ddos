import { describe, expect, it } from 'vitest';
import { computeFreshness, STALE_THRESHOLD_MS, UNAVAILABLE_THRESHOLD_MS } from './freshness';

const HOUR_MS = 60 * 60 * 1000;
const now = Date.UTC(2025, 0, 15, 12, 0, 0);

describe('computeFreshness', () => {
  it('0 h de antigüedad es fresh', () => {
    expect(computeFreshness(now, now)).toBe('fresh');
  });

  it('24 h de antigüedad es fresh', () => {
    expect(computeFreshness(now - 24 * HOUR_MS, now)).toBe('fresh');
  });

  it('25 h + 1 ms es stale', () => {
    expect(computeFreshness(now - (25 * HOUR_MS + 1), now)).toBe('stale');
  });

  it('48 h + 1 ms es unavailable', () => {
    expect(computeFreshness(now - (48 * HOUR_MS + 1), now)).toBe('unavailable');
  });

  it('exactamente 25 h no escala a stale', () => {
    expect(STALE_THRESHOLD_MS).toBe(25 * HOUR_MS);
    expect(computeFreshness(now - 25 * HOUR_MS, now)).toBe('fresh');
  });

  it('exactamente 48 h no escala a unavailable', () => {
    expect(UNAVAILABLE_THRESHOLD_MS).toBe(48 * HOUR_MS);
    expect(computeFreshness(now - 48 * HOUR_MS, now)).toBe('stale');
  });
});
