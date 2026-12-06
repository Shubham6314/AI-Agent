import { Body, Controller, Inject, Param, Post } from '@nestjs/common';
import { CodebaseAskService } from './codebase-ask.service';
import { SemanticSearchService } from './semantic-search.service';

@Controller('workspaces')
export class SearchController {
  constructor(
    @Inject(SemanticSearchService) private readonly searchService: SemanticSearchService,
    @Inject(CodebaseAskService) private readonly askService: CodebaseAskService,
  ) {}

  @Post(':workspaceId/search')
  search(@Param('workspaceId') workspaceId: string, @Body() body: unknown) {
    return this.searchService.search(workspaceId, body);
  }

  @Post(':workspaceId/ask')
  ask(@Param('workspaceId') workspaceId: string, @Body() body: unknown) {
    return this.askService.ask(workspaceId, body);
  }
}
