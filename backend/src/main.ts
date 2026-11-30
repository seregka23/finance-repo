import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { ApiErrorFilter } from './auth/api-error.filter.js';
import { nestLogger } from './backend-logger.js';
import { requestLogging } from './request-logging.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { logger: nestLogger });
  app.use(requestLogging());
  app.useGlobalFilters(new ApiErrorFilter(app.get(HttpAdapterHost), false));
  await app.listen(process.env.PORT ?? 3000);
}
await bootstrap();
