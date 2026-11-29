import { AsyncLocalStorage } from 'node:async_hooks';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/postgres/client.js';
import { PostgresDatabase } from './database/postgres.database.js';
import { PrismaService } from './database/prisma.service.js';
import { createWorker } from './worker-runtime.js';

type PostgresBindings = Pick<
  Env,
  'APP_ENVIRONMENT' | 'INFRASTRUCTURE_PROBE_ENABLED'
> & {
  FINANCE_POSTGRES?: Hyperdrive;
  SUPABASE_DATABASE_URL?: string;
};

const clients = new AsyncLocalStorage<PrismaClient>();

function currentClient(): PrismaClient {
  const client = clients.getStore();
  if (!client) throw new Error('PostgreSQL needs an active request');
  return client;
}

const database = new PostgresDatabase(currentClient);
const prisma = {
  $queryRaw: database.queryRaw.bind(database),
  get authSession() {
    return currentClient().authSession;
  },
  get authUser() {
    return currentClient().authUser;
  },
  get household() {
    return currentClient().household;
  },
  get householdMember() {
    return currentClient().householdMember;
  },
  get infrastructureProbe() {
    return currentClient().infrastructureProbe;
  },
  get postingRequest() {
    return currentClient().postingRequest;
  },
  get reserve() {
    return currentClient().reserve;
  },
  get reserveMovement() {
    return currentClient().reserveMovement;
  },
  get transaction() {
    return currentClient().transaction;
  },
};

export default createWorker(
  () => new PrismaService(database, prisma),
  async (bindings: PostgresBindings, context, handle) => {
    const connectionString =
      bindings.FINANCE_POSTGRES?.connectionString ??
      (bindings.APP_ENVIRONMENT === 'local'
        ? bindings.SUPABASE_DATABASE_URL
        : undefined);
    if (!connectionString) throw new Error('PostgreSQL binding is missing');
    const client = new PrismaClient({
      adapter: new PrismaPg(
        { connectionString, max: 1 },
        { schema: 'finance_app' },
      ),
    });
    try {
      return await clients.run(client, handle);
    } finally {
      context.waitUntil(client.$disconnect().catch(() => undefined));
    }
  },
);
