import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReportCache } from './report-cache.js';
import { ReportsService } from './reports.js';
import type { HouseholdAccessService } from '../households/household-access.service.js';
import type { PrismaService } from '../database/prisma.service.js';

const config = {
  url: 'https://cache.example.test',
  token: 'synthetic',
  environment: 'test',
};
const identity = { subject: 'subject', email: 'member@example.test' };
const scope = { timeZone: 'UTC', revision: 'a'.repeat(32) };
const totals = {
  incomeMinor: '0',
  expenseMinor: '0',
  netMinor: '0',
  missingFxCount: 0,
  originalCurrencies: [],
};
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
describe('report cache', () => {
  it('sends authenticated bounded GET and SET commands', async () => {
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ result: JSON.stringify({ ok: true }) })),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ result: 'OK' })));
    const cache = new ReportCache(config);
    const key = cache.key('house', 'a'.repeat(32), 'monthly', '2025-01');
    expect(
      await cache.get(
        key,
        (v): v is { ok: boolean } =>
          typeof v === 'object' && v !== null && 'ok' in v,
      ),
    ).toEqual({ value: { ok: true }, available: true });
    await cache.set(key, { ok: true });
    expect(JSON.parse(fetcher.mock.calls[0][1]!.body as string)).toEqual([
      'GET',
      key,
    ]);
    expect(JSON.parse(fetcher.mock.calls[1][1]!.body as string)).toEqual([
      'SET',
      key,
      '{"ok":true}',
      'EX',
      '60',
    ]);
    expect(fetcher.mock.calls[0][1]).toMatchObject({
      redirect: 'manual',
      headers: { Authorization: 'Bearer synthetic' },
    });
  });
  it('bypasses invalid config, bad responses, oversize values and times out', async () => {
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ result: 'x'.repeat(270000) })),
      )
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(() => new Promise(() => {}));
    const cache = new ReportCache(config);
    const accept = (_v: unknown): _v is object => true;
    expect((await cache.get('key', accept)).available).toBe(false);
    expect((await cache.get('key', accept)).available).toBe(false);
    vi.useFakeTimers();
    const pending = cache.get('key', accept);
    await vi.advanceTimersByTimeAsync(201);
    expect((await pending).available).toBe(false);
    expect(new ReportCache({ ...config, url: 'http://invalid' }).enabled).toBe(
      false,
    );
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it('rejects redirects without following them', async () => {
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(null, {
          status: 302,
          headers: { Location: 'https://other.invalid' },
        }),
      );
    const cache = new ReportCache(config);
    expect(await cache.get('key', (_v): _v is object => true)).toEqual({
      value: null,
      available: false,
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][1]).toMatchObject({ redirect: 'manual' });
  });
  it('rechecks access and revision on hits and skips the expensive snapshot', async () => {
    const payload = {
      month: '2025-01',
      monthTransactionCount: 0,
      matchedTransactionCount: 0,
      totals,
      byCategory: [],
      byMerchant: [],
      balances: [],
    };
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ result: JSON.stringify(payload) })),
    );
    const query = vi.fn().mockResolvedValue([scope]);
    const access = { get: vi.fn() };
    const service = new ReportsService(
      access as unknown as HouseholdAccessService,
      { $queryRaw: query } as unknown as PrismaService,
      new ReportCache(config),
    );
    expect(await service.monthly(identity, 'h', { month: '2025-01' })).toEqual(
      payload,
    );
    expect(query).toHaveBeenCalledTimes(2);
    expect(access.get).not.toHaveBeenCalled();
  });
  it('fails closed on revoked access after Redis and uses the guarded snapshot', async () => {
    const payload = {
      month: '2025-01',
      monthTransactionCount: 0,
      matchedTransactionCount: 0,
      totals,
      byCategory: [],
      byMerchant: [],
      balances: [],
    };
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ result: JSON.stringify(payload) })),
    );
    const query = vi
      .fn()
      .mockResolvedValueOnce([scope])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    const service = new ReportsService(
      { get: vi.fn() } as unknown as HouseholdAccessService,
      { $queryRaw: query } as unknown as PrismaService,
      new ReportCache(config),
    );
    await expect(
      service.monthly(identity, 'h', { month: '2025-01' }),
    ).rejects.toMatchObject({ status: 404 });
    expect(query).toHaveBeenCalledTimes(3);
  });
});
