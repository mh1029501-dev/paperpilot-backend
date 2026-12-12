import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { AppModule } from '../src/app.module';

let cachedHandler: any = null;
let initPromise: Promise<any> | null = null;

async function getHandler() {
  if (cachedHandler) return cachedHandler;
  if (!initPromise) {
    initPromise = (async () => {
      const app = await NestFactory.create(AppModule);
      app.setGlobalPrefix('api');
      app.enableCors({
        origin: true,
        credentials: true,
      });
      app.useGlobalPipes(
        new ValidationPipe({ whitelist: true, transform: true }),
      );
      await app.init();
      cachedHandler = app.getHttpAdapter().getInstance();
      return cachedHandler;
    })();
  }
  return initPromise;
}

export default async function handler(req: any, res: any) {
  const expressApp = await getHandler();
  return expressApp(req, res);
}