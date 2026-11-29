import {
  Controller,
  Get,
  Inject,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  PRISMA_CLIENT,
  type DatabasePrismaClient,
} from './database/prisma-client.js';

export { DATABASE } from './database/database.tokens.js';

@Controller('api/health')
export class HealthController {
  constructor(
    @Inject(PRISMA_CLIENT) private readonly prisma: DatabasePrismaClient,
  ) {}

  @Get()
  async check(): Promise<{ status: 'ok'; database: 'ok' }> {
    try {
      const result = await this.prisma.$queryRaw<
        { ok: number | bigint }[]
      >`SELECT 1 AS ok`;
      if (result[0]?.ok === 1 || result[0]?.ok === 1n) {
        return { status: 'ok', database: 'ok' };
      }
    } catch {
      // Return no query, binding, or database internals to the caller.
    }
    throw new ServiceUnavailableException('Database is unavailable');
  }
}
