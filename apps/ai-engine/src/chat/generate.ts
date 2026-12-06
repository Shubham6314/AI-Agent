import type { AiChatResponse } from '@devpilot/shared-types';
import { createTextGenerationProvider } from '../providers/create-provider';
import type { AiEngineEnv } from '../config/env';
import type { TextGenerationProvider } from '../providers/types';

export async function generateChatResponse(
  message: string,
  env: AiEngineEnv,
  provider?: TextGenerationProvider,
): Promise<AiChatResponse> {
  const resolved = provider ?? createTextGenerationProvider(env);
  const result = await resolved.generateText({ message });
  return {
    provider: result.provider,
    model: result.model,
    text: result.text,
    usage: result.usage,
  };
}
