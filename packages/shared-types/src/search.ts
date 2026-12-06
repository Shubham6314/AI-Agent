/**
 * Shared contracts for semantic search and codebase Q&A (Milestone 5.2).
 */

export const SEMANTIC_SEARCH_DEFAULT_TOP_K = 5;
export const SEMANTIC_SEARCH_MAX_TOP_K = 10;
export const CODEBASE_ASK_MAX_QUESTION_LENGTH = 4_000;

export interface SemanticSearchRequest {
  query: string;
  topK?: number;
}

export interface SemanticSearchHit {
  filePath: string;
  language: string | null;
  startLine: number;
  endLine: number;
  content: string;
  similarity: number;
}

export interface SemanticSearchResponse {
  results: SemanticSearchHit[];
}

export interface CodebaseAskRequest {
  question: string;
  topK?: number;
}

export interface CodebaseAskSource {
  filePath: string;
  startLine: number;
  endLine: number;
}

export interface CodebaseAskResponse {
  answer: string;
  sources: CodebaseAskSource[];
  /** True when no usable indexed context was retrieved. */
  insufficientContext: boolean;
}

/** Internal AI-engine RAG generation contract (Nest → AI engine). */
export interface CodebaseRagGenerateRequest {
  question: string;
  contexts: Array<{
    filePath: string;
    language: string | null;
    startLine: number;
    endLine: number;
    content: string;
  }>;
}

export interface CodebaseRagGenerateResponse {
  provider: 'gemini' | 'groq' | 'ollama';
  model: string;
  answer: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function parseSemanticSearchRequest(body: unknown): Required<SemanticSearchRequest> {
  if (!isRecord(body)) throw new Error('Request body must be an object');
  if (!isString(body.query)) throw new Error('query is required');
  const query = body.query.trim();
  if (!query) throw new Error('query must not be empty');
  if (query.length > CODEBASE_ASK_MAX_QUESTION_LENGTH) {
    throw new Error(`query must be at most ${CODEBASE_ASK_MAX_QUESTION_LENGTH} characters`);
  }

  let topK = SEMANTIC_SEARCH_DEFAULT_TOP_K;
  if (body.topK !== undefined) {
    if (!isNumber(body.topK) || !Number.isInteger(body.topK)) {
      throw new Error('topK must be an integer');
    }
    if (body.topK < 1 || body.topK > SEMANTIC_SEARCH_MAX_TOP_K) {
      throw new Error(`topK must be between 1 and ${SEMANTIC_SEARCH_MAX_TOP_K}`);
    }
    topK = body.topK;
  }

  return { query, topK };
}

export function parseCodebaseAskRequest(body: unknown): Required<CodebaseAskRequest> {
  if (!isRecord(body)) throw new Error('Request body must be an object');
  if (!isString(body.question)) throw new Error('question is required');
  const question = body.question.trim();
  if (!question) throw new Error('question must not be empty');
  if (question.length > CODEBASE_ASK_MAX_QUESTION_LENGTH) {
    throw new Error(
      `question must be at most ${CODEBASE_ASK_MAX_QUESTION_LENGTH} characters`,
    );
  }

  let topK = SEMANTIC_SEARCH_DEFAULT_TOP_K;
  if (body.topK !== undefined) {
    if (!isNumber(body.topK) || !Number.isInteger(body.topK)) {
      throw new Error('topK must be an integer');
    }
    if (body.topK < 1 || body.topK > SEMANTIC_SEARCH_MAX_TOP_K) {
      throw new Error(`topK must be between 1 and ${SEMANTIC_SEARCH_MAX_TOP_K}`);
    }
    topK = body.topK;
  }

  return { question, topK };
}

export function parseCodebaseRagGenerateRequest(body: unknown): CodebaseRagGenerateRequest {
  if (!isRecord(body)) throw new Error('Request body must be an object');
  if (!isString(body.question)) throw new Error('question is required');
  const question = body.question.trim();
  if (!question) throw new Error('question must not be empty');
  if (!Array.isArray(body.contexts) || body.contexts.length === 0) {
    throw new Error('contexts must be a non-empty array');
  }

  const contexts = body.contexts.map((item, index) => {
    if (!isRecord(item)) throw new Error(`contexts[${index}] must be an object`);
    if (!isString(item.filePath) || !item.filePath.trim()) {
      throw new Error(`contexts[${index}].filePath is required`);
    }
    if (!(item.language === null || isString(item.language))) {
      throw new Error(`contexts[${index}].language must be a string or null`);
    }
    if (!isNumber(item.startLine) || !isNumber(item.endLine)) {
      throw new Error(`contexts[${index}] line numbers must be finite numbers`);
    }
    if (!isString(item.content)) {
      throw new Error(`contexts[${index}].content is required`);
    }
    return {
      filePath: item.filePath,
      language: item.language,
      startLine: item.startLine,
      endLine: item.endLine,
      content: item.content,
    };
  });

  return { question, contexts };
}

export function isSemanticSearchResponse(value: unknown): value is SemanticSearchResponse {
  if (!isRecord(value) || !Array.isArray(value.results)) return false;
  return value.results.every(
    (hit) =>
      isRecord(hit) &&
      isString(hit.filePath) &&
      (hit.language === null || isString(hit.language)) &&
      isNumber(hit.startLine) &&
      isNumber(hit.endLine) &&
      isString(hit.content) &&
      isNumber(hit.similarity),
  );
}

export function isCodebaseAskResponse(value: unknown): value is CodebaseAskResponse {
  if (!isRecord(value)) return false;
  if (!isString(value.answer) || typeof value.insufficientContext !== 'boolean') return false;
  if (!Array.isArray(value.sources)) return false;
  return value.sources.every(
    (source) =>
      isRecord(source) &&
      isString(source.filePath) &&
      isNumber(source.startLine) &&
      isNumber(source.endLine),
  );
}

export function isCodebaseRagGenerateResponse(
  value: unknown,
): value is CodebaseRagGenerateResponse {
  if (!isRecord(value)) return false;
  if (value.provider !== 'gemini' && value.provider !== 'groq' && value.provider !== 'ollama') {
    return false;
  }
  return isString(value.model) && value.model.trim() !== '' && isString(value.answer);
}
