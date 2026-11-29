import type { PrismaClient } from '../generated/prisma/client.js';
import type { Sql } from '@prisma/client/runtime/wasm-compiler-edge';

/** The model operations used by the application; provider wiring supplies this token. */
export type DatabasePrismaClient = {
  authSession: Pick<PrismaClient['authSession'], 'deleteMany'>;
  authUser: Pick<PrismaClient['authUser'], 'findFirst' | 'findUnique'>;
  household: Pick<PrismaClient['household'], 'findFirst'>;
  householdMember: Pick<
    PrismaClient['householdMember'],
    'findFirst' | 'findMany'
  >;
  infrastructureProbe: Pick<
    PrismaClient['infrastructureProbe'],
    'create' | 'findUnique' | 'deleteMany'
  >;
  postingRequest: Pick<PrismaClient['postingRequest'], 'findFirst'>;
  reserve: Pick<PrismaClient['reserve'], 'findFirst'>;
  reserveMovement: Pick<PrismaClient['reserveMovement'], 'findMany'> & {
    aggregate(args: {
      where: { householdId: string; reserveId: string };
      _sum: { amountMinor: true };
    }): PromiseLike<{ _sum: { amountMinor: bigint | null } }>;
    groupBy(args: {
      by: ('reserveId' | 'accountId')[];
      where: { householdId: string; transactionId: string };
      _sum: { amountMinor: true };
    }): PromiseLike<
      {
        reserveId: string;
        accountId: string;
        _sum: { amountMinor: bigint | null };
      }[]
    >;
  };
  transaction: Pick<PrismaClient['transaction'], 'findFirst' | 'findMany'>;
  $queryRaw<T = unknown>(
    query: TemplateStringsArray | Sql,
    ...values: unknown[]
  ): PromiseLike<T>;
};
