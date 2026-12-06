import { Module } from '@nestjs/common';
import { OperatorRecoveryGuard } from '../auth/operator-recovery.guard';
import { AiEngineModule } from '../ai-engine/ai-engine.module';
import { AgentRunsController } from './agent-runs.controller';
import { AgentRunsService } from './agent-runs.service';
import { FileChangeApprovalsService } from './file-change-approvals.service';

@Module({
  imports: [AiEngineModule],
  controllers: [AgentRunsController],
  providers: [AgentRunsService, FileChangeApprovalsService, OperatorRecoveryGuard],
})
export class AgentRunsModule {}
