import assert from 'node:assert/strict';
import { UnauthorizedException } from '@nestjs/common';
import { describe, it, before, after } from 'node:test';
import {
  OPERATOR_RECOVERY_TOKEN_HEADER,
  OperatorRecoveryGuard,
} from './operator-recovery.guard';

before(() => {
  process.env.DATABASE_URL ??=
    'postgresql://USER:PASSWORD@localhost:5432/devpilot_db?schema=public';
  process.env.PUBLIC_API_BASE_URL ??= 'http://127.0.0.1:3000';
  process.env.EMBEDDING_MODEL ??= 'gemini-embedding-001';
  process.env.EMBEDDING_DIMENSIONS ??= '768';
});

function contextWithToken(token: string | undefined) {
  const headers: Record<string, string> = {};
  if (token !== undefined) {
    headers[OPERATOR_RECOVERY_TOKEN_HEADER] = token;
  }
  return {
    switchToHttp: () => ({
      getRequest: () => ({ headers }),
    }),
  };
}

describe('OperatorRecoveryGuard (7.1.3C4B)', () => {
  const previous = process.env.OPERATOR_RECOVERY_TOKEN;

  after(() => {
    if (previous === undefined) {
      delete process.env.OPERATOR_RECOVERY_TOKEN;
    } else {
      process.env.OPERATOR_RECOVERY_TOKEN = previous;
    }
  });

  it('rejects when OPERATOR_RECOVERY_TOKEN is unset', () => {
    delete process.env.OPERATOR_RECOVERY_TOKEN;
    const guard = new OperatorRecoveryGuard();
    assert.throws(
      () => guard.canActivate(contextWithToken('anything') as never),
      (error: unknown) =>
        error instanceof UnauthorizedException &&
        /not configured/i.test(String((error as UnauthorizedException).message)),
    );
  });

  it('rejects missing token header', () => {
    process.env.OPERATOR_RECOVERY_TOKEN = 'secret-token';
    const guard = new OperatorRecoveryGuard();
    assert.throws(
      () => guard.canActivate(contextWithToken(undefined) as never),
      (error: unknown) => error instanceof UnauthorizedException,
    );
  });

  it('rejects wrong token', () => {
    process.env.OPERATOR_RECOVERY_TOKEN = 'secret-token';
    const guard = new OperatorRecoveryGuard();
    assert.throws(
      () => guard.canActivate(contextWithToken('wrong') as never),
      (error: unknown) => error instanceof UnauthorizedException,
    );
  });

  it('allows matching token', () => {
    process.env.OPERATOR_RECOVERY_TOKEN = 'secret-token';
    const guard = new OperatorRecoveryGuard();
    assert.equal(guard.canActivate(contextWithToken('secret-token') as never), true);
  });
});
