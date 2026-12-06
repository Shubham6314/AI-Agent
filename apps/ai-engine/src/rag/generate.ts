import type { CodebaseRagGenerateRequest, CodebaseRagGenerateResponse } from '@devpilot/shared-types';
import type { AiEngineEnv } from '../config/env';
import { createTextGenerationProvider } from '../providers/create-provider';
import type { TextGenerationProvider } from '../providers/types';
import { buildCodebaseRagUserMessage, CODEBASE_RAG_SYSTEM_INSTRUCTION } from './prompt';

export async function generateCodebaseRagAnswer(
  input: CodebaseRagGenerateRequest,
  env: AiEngineEnv,
  provider?: TextGenerationProvider,
): Promise<CodebaseRagGenerateResponse> {
  const resolved = provider ?? createTextGenerationProvider(env);
  const result = await resolved.generateText({
    systemInstruction: CODEBASE_RAG_SYSTEM_INSTRUCTION,
    message: buildCodebaseRagUserMessage(input),
  });

  return {
    provider: result.provider,
    model: result.model,
    answer: result.text,
  };
}
