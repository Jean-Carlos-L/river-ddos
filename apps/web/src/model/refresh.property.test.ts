import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { initialRefreshState, refreshReducer, type RefreshAction } from './refresh';

type Result = { ok: true; data: number; at: number } | { ok: false };

const resultArb: fc.Arbitrary<Result> = fc.oneof(
  fc.record({
    ok: fc.constant(true as const),
    data: fc.integer(),
    at: fc.nat(),
  }),
  fc.constant({ ok: false as const }),
);

describe('refreshReducer (Property 6)', () => {
  /**
   * Property 6: Una falla periódica conserva los datos
   * **Validates: Requirements 5.5**
   */
  it('termina con los datos del último éxito y refreshFailed solo si el último resultado fue un fallo posterior a un éxito', () => {
    fc.assert(
      fc.property(fc.array(resultArb, { maxLength: 30 }), (results) => {
        let state = initialRefreshState<number>();
        for (const r of results) {
          const action: RefreshAction<number> = r.ok
            ? { type: 'success', data: r.data, at: r.at }
            : { type: 'failure' };
          state = refreshReducer(state, action);
        }

        let lastSuccess: Extract<Result, { ok: true }> | undefined;
        for (const r of results) if (r.ok) lastSuccess = r;
        const last = results[results.length - 1];

        expect(state.data).toBe(lastSuccess?.data);
        expect(state.refreshFailed).toBe(last !== undefined && !last.ok && lastSuccess !== undefined);
      }),
      { numRuns: 200 },
    );
  });

  it('un fallo tras un éxito conserva los datos y marca el aviso', () => {
    const ok = refreshReducer(initialRefreshState<string>(), { type: 'success', data: 'x', at: 1 });
    const failed = refreshReducer(ok, { type: 'failure' });
    expect(failed).toMatchObject({ status: 'ready', data: 'x', refreshFailed: true });
  });
});
