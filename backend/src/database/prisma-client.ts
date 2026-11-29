import type { PrismaService } from './prisma.service.js';
import type { Sql } from '@prisma/client/runtime/wasm-compiler-edge';

/** The model operations used by the application; provider wiring supplies this token. */
export const PRISMA_CLIENT = Symbol('PRISMA_CLIENT');
export type DatabasePrismaClient = {
  authSession: Pick<PrismaService['authSession'], 'deleteMany'>;
  authUser: Pick<PrismaService['authUser'], 'findFirst' | 'findUnique'>;
  household: Pick<PrismaService['household'], 'findFirst'>;
  householdMember: Pick<
    PrismaService['householdMember'],
    'findFirst' | 'findMany'
  >;
  infrastructureProbe: Pick<
    PrismaService['infrastructureProbe'],
    'create' | 'findUnique' | 'deleteMany'
  >;
  postingRequest: Pick<PrismaService['postingRequest'], 'findFirst'>;
  reserve: Pick<PrismaService['reserve'], 'findFirst'>;
  reserveMovement: Pick<PrismaService['reserveMovement'], 'findMany'> & {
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
  transaction: Pick<PrismaService['transaction'], 'findFirst' | 'findMany'>;
  $queryRaw<T = unknown>(
    query: TemplateStringsArray | Sql,
    ...values: unknown[]
  ): PromiseLike<T>;
};
