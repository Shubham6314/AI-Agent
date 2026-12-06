import { Module } from '@nestjs/common';
import { loadApiEnv } from '../config/env';
import { AiEngineClient } from './ai-engine.client';

@Module({
  providers: [
    {
      provide: AiEngineClient,
      useFactory: () => {
        const env = loadApiEnv();
        return new AiEngineClient(
          env.AI_ENGINE_URL,
          env.AI_ENGINE_TIMEOUT_MS,
          env.AI_ENGINE_INDEX_TIMEOUT_MS,
        );
      },
    },
  ],
  exports: [AiEngineClient],
})
export class AiEngineModule {}
