import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { loadApiEnv } from '../config/env';

/** Header carrying the shared operator recovery secret (Milestone 7.1.3C4B). */
export const OPERATOR_RECOVERY_TOKEN_HEADER = 'x-devpilot-operator-token';

/**
 * Minimal operator authorization for incomplete proposal-batch recovery.
 *
 * Gap: this Nest API has no user/role/permission model. Rather than leave recovery
 * unauthenticated like other workspace routes, this guard requires a shared secret
 * (`OPERATOR_RECOVERY_TOKEN`) presented in {@link OPERATOR_RECOVERY_TOKEN_HEADER}.
 * Operator identity for audit is supplied separately in the request body (`operatorId`).
 */
@Injectable()
export class OperatorRecoveryGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{
      headers?: Record<string, string | string[] | undefined>;
    }>();
    const provided = readHeader(request.headers, OPERATOR_RECOVERY_TOKEN_HEADER);
    const expected = loadApiEnv().OPERATOR_RECOVERY_TOKEN;

    if (!expected) {
      throw new UnauthorizedException(
        'Operator recovery is not configured (OPERATOR_RECOVERY_TOKEN is unset)',
      );
    }
    if (!provided || !safeEqual(provided, expected)) {
      throw new UnauthorizedException('Invalid or missing operator recovery token');
    }
    return true;
  }
}

function readHeader(
  headers: Record<string, string | string[] | undefined> | undefined,
  name: string,
): string {
  if (!headers) return '';
  const raw = headers[name] ?? headers[name.toLowerCase()];
  if (typeof raw === 'string') return raw.trim();
  if (Array.isArray(raw) && typeof raw[0] === 'string') return raw[0].trim();
  return '';
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.length !== right.length) {
    return false;
  }
  return timingSafeEqual(left, right);
}
