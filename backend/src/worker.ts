import { createD1PrismaService } from './database/prisma-d1.js';
import { createWorker } from './worker-runtime.js';

export default createWorker((bindings: Env) =>
  createD1PrismaService(bindings.DB),
);
