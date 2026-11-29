import { PrismaD1 } from '@prisma/adapter-d1';
import { PrismaClient } from '../generated/prisma/client.js';
import type { Database } from './database.types.js';
import { PrismaService } from './prisma.service.js';

/** D1 batches provide atomic writes; Prisma handles typed reads. */
export function createD1PrismaService(
  binding: D1Database,
  atomicDatabase: Database = binding,
): PrismaService {
  const client = new PrismaClient({ adapter: new PrismaD1(binding) });
  return new PrismaService(atomicDatabase, client);
}
