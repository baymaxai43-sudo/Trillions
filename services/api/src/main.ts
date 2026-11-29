import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });
  // Room for up to 4 photos (base64) on an agent request.
  app.useBodyParser('json', { limit: '25mb' });
  app.enableCors({ origin: (process.env.CORS_ORIGINS ?? '').split(',').filter(Boolean) });
  app.setGlobalPrefix('v1', { exclude: ['health', 'privacy', 'terms'] });
  await app.listen(Number(process.env.PORT ?? 4000));
}
bootstrap();
