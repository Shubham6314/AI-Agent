import { Module } from '@nestjs/common';
import { AiEngineModule } from '../ai-engine/ai-engine.module';
import { CodeChunkRepository } from './code-chunk.repository';
import { IndexingController } from './indexing.controller';
import { IndexingService } from './indexing.service';

@Module({
  imports: [AiEngineModule],
  controllers: [IndexingController],
  providers: [IndexingService, CodeChunkRepository],
  exports: [IndexingService, CodeChunkRepository],
})
export class IndexingModule {}
