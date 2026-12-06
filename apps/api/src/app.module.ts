import { Module } from '@nestjs/common';
import { AgentRunsModule } from './agent-runs/agent-runs.module';
import { AiModule } from './ai/ai.module';
import { HealthModule } from './health/health.module';
import { IndexingModule } from './indexing/indexing.module';
import { PrismaModule } from './prisma/prisma.module';
import { ProjectsModule } from './projects/projects.module';
import { SearchModule } from './search/search.module';

@Module({
  imports: [
    PrismaModule,
    HealthModule,
    ProjectsModule,
    AiModule,
    IndexingModule,
    SearchModule,
    AgentRunsModule,
  ],
})
export class AppModule {}


