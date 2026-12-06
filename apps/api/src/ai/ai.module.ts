import { Module } from '@nestjs/common';
import { AiEngineModule } from '../ai-engine/ai-engine.module';
import { AiController } from './ai.controller';
import { AiService } from './ai.service';

@Module({
  imports: [AiEngineModule],
  controllers: [AiController],
  providers: [AiService],
})
export class AiModule {}
