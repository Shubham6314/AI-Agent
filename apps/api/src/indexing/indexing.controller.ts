import { Controller, Get, Inject, Param, Post } from '@nestjs/common';
import { IndexingService } from './indexing.service';

@Controller('workspaces')
export class IndexingController {
  constructor(@Inject(IndexingService) private readonly indexingService: IndexingService) {}

  @Post(':workspaceId/index')
  indexWorkspace(@Param('workspaceId') workspaceId: string) {
    return this.indexingService.indexWorkspace(workspaceId);
  }

  @Get(':workspaceId/index-status')
  getIndexStatus(@Param('workspaceId') workspaceId: string) {
    return this.indexingService.getIndexStatus(workspaceId);
  }

  @Get(':workspaceId/index-stats')
  getIndexStats(@Param('workspaceId') workspaceId: string) {
    return this.indexingService.getIndexStats(workspaceId);
  }
}
