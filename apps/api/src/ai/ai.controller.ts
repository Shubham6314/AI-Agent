import { Body, Controller, Inject, Post } from '@nestjs/common';
import { AiService } from './ai.service';

@Controller('ai')
export class AiController {
  constructor(@Inject(AiService) private readonly aiService: AiService) {}

  @Post('chat')
  chat(@Body() body: unknown) {
    return this.aiService.chat(body);
  }
}
