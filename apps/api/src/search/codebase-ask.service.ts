import {
  BadGatewayException,
  BadRequestException,
  GatewayTimeoutException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  parseCodebaseAskRequest,
  type CodebaseAskResponse,
  type SemanticSearchHit,
} from '@devpilot/shared-types';
import {
  AiEngineClient,
  AiEngineRequestError,
  AiEngineUnavailableError,
} from '../ai-engine/ai-engine.client';
import { SemanticSearchService } from './semantic-search.service';

/** Drop very weak matches so RAG does not invent from noise. */
const MIN_SIMILARITY = 0.2;

const INSUFFICIENT_ANSWER =
  'I could not find enough relevant indexed code in this workspace to answer confidently. Try indexing the workspace again, or ask a more specific question.';

@Injectable()
export class CodebaseAskService {
  constructor(
    @Inject(SemanticSearchService) private readonly search: SemanticSearchService,
    @Inject(AiEngineClient) private readonly aiEngine: AiEngineClient,
  ) {}

  async ask(workspaceId: string, rawBody: unknown): Promise<CodebaseAskResponse> {
    let question: string;
    let topK: number;
    try {
      ({ question, topK } = parseCodebaseAskRequest(rawBody));
    } catch (error: unknown) {
      throw new BadRequestException(error instanceof Error ? error.message : 'Invalid request');
    }

    let results: SemanticSearchHit[];
    try {
      const search = await this.search.search(workspaceId, { query: question, topK });
      results = search.results.filter((hit) => hit.similarity >= MIN_SIMILARITY);
    } catch (error: unknown) {
      if (error instanceof NotFoundException || error instanceof BadRequestException) {
        throw error;
      }
      throw error;
    }

    if (results.length === 0) {
      return {
        answer: INSUFFICIENT_ANSWER,
        sources: [],
        insufficientContext: true,
      };
    }

    try {
      const generated = await this.aiEngine.generateCodebaseAnswer({
        question,
        contexts: results.map((hit) => ({
          filePath: hit.filePath,
          language: hit.language,
          startLine: hit.startLine,
          endLine: hit.endLine,
          content: hit.content,
        })),
      });

      return {
        answer: generated.answer,
        sources: results.map((hit) => ({
          filePath: hit.filePath,
          startLine: hit.startLine,
          endLine: hit.endLine,
        })),
        insufficientContext: false,
      };
    } catch (error: unknown) {
      this.mapUpstreamError(error);
    }
  }

  private mapUpstreamError(error: unknown): never {
    if (error instanceof AiEngineUnavailableError) {
      if (error.message.toLowerCase().includes('timed out')) {
        throw new GatewayTimeoutException('AI engine timed out');
      }
      throw new ServiceUnavailableException('AI engine is unavailable');
    }

    if (error instanceof AiEngineRequestError) {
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
          throw new BadGatewayException('Failed to generate codebase answer');
      }
    }

    throw error;
  }
}
