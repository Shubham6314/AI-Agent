import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  AiEngineClient,
  AiEngineRequestError,
  AiEngineUnavailableError,
} from './ai-engine.client';


const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('AiEngineClient', () => {
  it('returns a validated scan result on success', async () => {
    const payload = {
      rootPath: 'D:\\projects\\demo',
      scannedAt: new Date().toISOString(),
      languages: [{ name: 'TypeScript', fileCount: 2 }],
      frameworks: [{ name: 'React', evidence: ['package.json:react'] }],
      fileCount: 2,
      directoryCount: 1,
      ignoredCount: 0,
      truncated: false,
      tree: { name: 'demo', path: '.', type: 'directory', children: [] },
      warnings: [],
    };

    globalThis.fetch = (async () =>
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    const client = new AiEngineClient('http://localhost:3001', 1000);
    const result = await client.scanWorkspace({ rootPath: 'D:\\projects\\demo' });
    assert.equal(result.fileCount, 2);
    assert.equal(result.languages[0]?.name, 'TypeScript');
  });

  it('throws when the AI engine is unavailable', async () => {
    globalThis.fetch = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;

    const client = new AiEngineClient('http://localhost:3001', 1000);
    await assert.rejects(
      () => client.scanWorkspace({ rootPath: 'D:\\projects\\demo' }),
      (error: unknown) => {
        assert.ok(error instanceof AiEngineUnavailableError);
        return true;
      },
    );
  });

  it('throws when the AI engine times out', async () => {
    globalThis.fetch = ((_, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        const signal = init?.signal;
        if (!signal) {
          reject(new Error('missing signal'));
          return;
        }
        signal.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      })) as typeof fetch;

    const client = new AiEngineClient('http://localhost:3001', 20);
    await assert.rejects(
      () => client.scanWorkspace({ rootPath: 'D:\\projects\\demo' }),
      (error: unknown) => {
        assert.ok(error instanceof AiEngineUnavailableError);
        assert.match(error.message, /timed out/i);
        return true;
      },
    );
  });

  it('throws when the AI engine returns an invalid payload', async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ ok: false }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    const client = new AiEngineClient('http://localhost:3001', 1000);
    await assert.rejects(
      () => client.scanWorkspace({ rootPath: 'D:\\projects\\demo' }),
      (error: unknown) => {
        assert.ok(error instanceof AiEngineRequestError);
        assert.match(error.message, /invalid scan result/i);
        return true;
      },
    );
  });

  it('maps AI engine HTTP errors', async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ message: 'Directory not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    const client = new AiEngineClient('http://localhost:3001', 1000);
    await assert.rejects(
      () => client.scanWorkspace({ rootPath: 'D:\\missing' }),
      (error: unknown) => {
        assert.ok(error instanceof AiEngineRequestError);
        assert.equal(error.statusCode, 404);
        assert.match(error.message, /Directory not found/);
        return true;
      },
    );
  });

  it('returns validated chat responses', async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          provider: 'gemini',
          model: 'gemini-3.8-flash',
          text: 'NestJS is a framework.',
          usage: { inputTokens: 1, outputTokens: 2 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch;

    const client = new AiEngineClient('http://localhost:3001', 1000);
    const result = await client.generateText({ message: 'Explain NestJS' });
    assert.equal(result.provider, 'gemini');
    assert.match(result.text, /NestJS/);
  });

  it('throws when chat AI engine is unavailable', async () => {
    globalThis.fetch = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;

    const client = new AiEngineClient('http://localhost:3001', 1000);
    await assert.rejects(
      () => client.generateText({ message: 'Hi' }),
      (error: unknown) => error instanceof AiEngineUnavailableError,
    );
  });
});

