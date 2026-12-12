import { Controller, Get } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';

@Controller('health')
export class HealthController {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  @Get()
  checkHealth() {
    const isConnected = this.connection.readyState === 1;
    return {
      ok: isConnected,
      backend: 'NestJS',
      database: isConnected ? 'MongoDB Connected' : 'Disconnected',
    };
  }
}