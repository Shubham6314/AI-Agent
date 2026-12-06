import {
  BadGatewayException,
  BadRequestException,
  GatewayTimeoutException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import { parseAiChatRequest } from '@devpilot/shared-types';
import {
  AiEngineClient,
  AiEngineRequestError,
  AiEngineUnavailableError,
} from '../ai-engine/ai-engine.client';

@Injectable()
export class AiService {
  constructor(@Inject(AiEngineClient) private readonly aiEngine: AiEngineClient) {}

  async chat(rawBody: unknown) {
    let message: string;
    try {
      ({ message } = parseAiChatRequest(rawBody));
    } catch (error: unknown) {
      throw new BadRequestException(error instanceof Error ? error.message : 'Invalid request');
    }

    try {
      return await this.aiEngine.generateText({ message });
    } catch (error: unknown) {
      if (error instanceof AiEngineUnavailableError) {
        if (error.message.toLowerCase().includes('timed out')) {
          throw new GatewayTimeoutException('AI engine timed out');
        }
        throw new ServiceUnavailableException('AI engine is unavailable');
      }

      if (error instanceof AiEngineRequestError) {
        this.mapUpstreamError(error);
      }

      throw error;
    }
  }

  private mapUpstreamError(error: AiEngineRequestError): never {
    switch (error.statusCode) {
      case 400:
        throw new BadRequestException(error.message);
      case 401:
      case 403:
        throw new UnauthorizedException('AI provider authentication failed');
      case 429:
        throw new HttpException('AI provider rate limit exceeded', HttpStatus.TOO_MANY_REQUESTS);

      case 503:
        throw new ServiceUnavailableException(error.message);
      case 504:
        throw new GatewayTimeoutException('AI provider request timed out');
      default:
        throw new BadGatewayException('Failed to generate AI response');
    }
  }
}
