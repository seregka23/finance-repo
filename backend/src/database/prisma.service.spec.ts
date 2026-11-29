import { describe, expect, it, vi } from 'vitest';
import type { Database } from './database.types.js';
import type { DatabasePrismaClient } from './prisma-client.js';
import { PrismaService } from './prisma.service.js';

describe('PrismaService database boundary', () => {
  it('delegates atomic batches and model reads through one provider', async () => {
    const statement = {} as D1PreparedStatement;
    const database = {
      prepare: vi.fn().mockReturnValue(statement),
      batch: vi.fn().mockResolvedValue([{ results: [] }]),
    };
    const client = {
      $queryRaw: vi.fn().mockResolvedValue([{ ok: 1 }]),
      authUser: { findUnique: vi.fn() },
    };
    const service = new PrismaService(
      database as unknown as Database,
      client as unknown as DatabasePrismaClient,
    );
    expect(service.prepare('SELECT 1')).toBe(statement);
    await service.batch([statement]);
    expect(database.batch).toHaveBeenCalledWith([statement]);
    await service.$queryRaw`SELECT 1`;
    expect(client.$queryRaw).toHaveBeenCalledOnce();
    expect(service.authUser).toBe(client.authUser);
  });
});
