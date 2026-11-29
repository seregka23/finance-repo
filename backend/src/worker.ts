import { PrismaService } from './database/prisma.service.js';
import { createWorker } from './worker-runtime.js';

export default createWorker(
  (bindings: Env) => bindings.DB,
  (database) => new PrismaService(database),
);
