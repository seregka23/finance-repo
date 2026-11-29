import { Injectable } from '@nestjs/common';
import type { Sql } from '@prisma/client/runtime/wasm-compiler-edge';
import type { Database } from './database.types.js';
import type { DatabasePrismaClient } from './prisma-client.js';

/** The application's database boundary. Batch writes are atomic on each provider. */
@Injectable()
export class PrismaService implements Database {
  constructor(
    private readonly database: Database,
    private readonly client: DatabasePrismaClient,
  ) {}
  prepare(sql: string) {
    return this.database.prepare(sql);
  }
  batch<T = unknown>(statements: D1PreparedStatement[]) {
    return this.database.batch<T>(statements);
  }
  $queryRaw<T = unknown>(
    query: TemplateStringsArray | Sql,
    ...values: unknown[]
  ) {
    return this.client.$queryRaw<T>(query, ...values);
  }
  get authSession() {
    return this.client.authSession;
  }
  get authUser() {
    return this.client.authUser;
  }
  get household() {
    return this.client.household;
  }
  get householdMember() {
    return this.client.householdMember;
  }
  get infrastructureProbe() {
    return this.client.infrastructureProbe;
  }
  get postingRequest() {
    return this.client.postingRequest;
  }
  get reserve() {
    return this.client.reserve;
  }
  get reserveMovement() {
    return this.client.reserveMovement;
  }
  get transaction() {
    return this.client.transaction;
  }
}
