import { describe, expect, it } from 'vitest';
import { isSerializationConflict } from './postgres.database.js';

describe('Postgres serialization retry classification', () => {
  it('recognizes driver and Prisma serialization/deadlock codes at nested boundaries', () => {
    for (const error of [
      { code: 'P2034' },
      { meta: { driverAdapterError: { cause: { originalCode: '40001' } } } },
      new Error('transaction failure', { cause: { sqlState: '40P01' } }),
    ])
      expect(isSerializationConflict(error)).toBe(true);
  });
  it('does not retry other errors or loop on cyclic causes', () => {
    const error: { code: string; cause?: unknown } = { code: '23505' };
    error.cause = error;
    expect(isSerializationConflict(error)).toBe(false);
    expect(isSerializationConflict(null)).toBe(false);
  });
});
