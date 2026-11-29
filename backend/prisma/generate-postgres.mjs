import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// Both database clients implement the same model contract during cutover.
const directory = new URL('./', import.meta.url);
const source = await readFile(new URL('schema.prisma', directory), 'utf8');
const schema = source
  .replace('provider = "sqlite"', 'provider = "postgresql"')
  .replace('../src/generated/prisma', '../../src/generated/postgres');
if (schema === source || !schema.includes('provider = "postgresql"')) {
  throw new Error('Cannot derive the PostgreSQL Prisma schema');
}

const temporary = await mkdtemp(
  fileURLToPath(new URL('.postgres-', directory)),
);
try {
  const path = `${temporary}/schema.prisma`;
  await writeFile(path, schema);
  execFileSync(
    process.execPath,
    [
      fileURLToPath(
        new URL('../node_modules/prisma/build/index.js', directory),
      ),
      'generate',
      '--schema',
      path,
    ],
    { stdio: 'inherit' },
  );
} finally {
  await rm(temporary, { recursive: true, force: true });
}
