import {
  createHealthResponse,
  DevPilotService,
  type HealthResponse,
} from '@devpilot/shared-types';

export function getHealthResponse(): HealthResponse {
  return createHealthResponse(DevPilotService.AiEngine);
}
