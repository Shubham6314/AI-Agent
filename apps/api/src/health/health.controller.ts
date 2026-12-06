import { Controller, Get, Inject } from '@nestjs/common';
import {
  createDatabaseHealthResponse,
  createHealthResponse,
  DevPilotService,
  type DatabaseHealthResponse,
  type HealthResponse,
} from '@devpilot/shared-types';
import { PrismaService } from '../prisma/prisma.service';

@Controller('health')
export class HealthController {
  // Explicit @Inject required: tsx/esbuild does not emit decorator metadata.
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}


  @Get()
  getHealth(): HealthResponse {
    return createHealthResponse(DevPilotService.Api);
  }

  @Get('db')
  async getDatabaseHealth(): Promise<DatabaseHealthResponse> {
    const healthy = await this.prisma.isHealthy();
    return createDatabaseHealthResponse(DevPilotService.Api, healthy ? 'up' : 'down');
  }
}
