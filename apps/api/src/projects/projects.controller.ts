import { Body, Controller, Delete, Get, Inject, Param, Post } from '@nestjs/common';
import { ProjectsService } from './projects.service';

@Controller()
export class ProjectsController {
  constructor(@Inject(ProjectsService) private readonly projectsService: ProjectsService) {}

  @Get('projects')
  listProjects() {
    return this.projectsService.listProjects();
  }

  @Get('projects/:projectId')
  getProject(@Param('projectId') projectId: string) {
    return this.projectsService.getProject(projectId);
  }

  @Post('projects')
  createProject(@Body() body: unknown) {
    return this.projectsService.createProject(body);
  }

  @Delete('projects/:projectId')
  deleteProject(@Param('projectId') projectId: string) {
    return this.projectsService.deleteProject(projectId);
  }

  @Post('workspaces/:workspaceId/scan')
  scanWorkspace(@Param('workspaceId') workspaceId: string) {
    return this.projectsService.scanWorkspace(workspaceId);
  }
}
