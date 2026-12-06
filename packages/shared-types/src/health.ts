/**
 * Shared health-check contract used by API and AI engine services.
 */

export type HealthStatus = 'ok' | 'degraded' | 'error';

export type DatabaseAvailability = 'up' | 'down';

export const DevPilotService = {
  Web: 'web',
  Api: 'api',
  AiEngine: 'ai-engine',
} as const;

export type DevPilotServiceName = (typeof DevPilotService)[keyof typeof DevPilotService];

export interface HealthResponse {
  status: HealthStatus;
  service: DevPilotServiceName;
  timestamp: string;
}

export interface DatabaseHealthResponse extends HealthResponse {
  database: DatabaseAvailability;
}

export function createHealthResponse(
  service: DevPilotServiceName,
  status: HealthStatus = 'ok',
): HealthResponse {
  return {
    status,
    service,
    timestamp: new Date().toISOString(),
  };
}

export function createDatabaseHealthResponse(
  service: DevPilotServiceName,
  database: DatabaseAvailability,
): DatabaseHealthResponse {
  return {
    status: database === 'up' ? 'ok' : 'error',
    service,
    timestamp: new Date().toISOString(),
    database,
  };
}
