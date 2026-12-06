import { Module } from '@nestjs/common';
import { AiEngineModule } from '../ai-engine/ai-engine.module';
import { IndexingModule } from '../indexing/indexing.module';
import { CodebaseAskService } from './codebase-ask.service';
import { SearchController } from './search.controller';
import { SemanticSearchService } from './semantic-search.service';

@Module({
  imports: [AiEngineModule, IndexingModule],
  controllers: [SearchController],
  providers: [SemanticSearchService, CodebaseAskService],
})
export class SearchModule {}
