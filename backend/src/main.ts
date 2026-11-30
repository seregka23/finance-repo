import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { requestLogging } from './request-logging.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.use(requestLogging());
  await app.listen(process.env.PORT ?? 3000);
}
await bootstrap();
