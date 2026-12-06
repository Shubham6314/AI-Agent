import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ProviderError } from '../providers/errors';
import type { TextGenerationInput, TextGenerationProvider } from '../providers/types';
import {
  generateJsonObject,
  parseJsonObject,
  repairJsonText,
  replaceBacktickStrings,
} from './llm-json';

function mockLlm(
  responses: string[] | ((input: TextGenerationInput, call: number) => string),
): TextGenerationProvider & { calls: TextGenerationInput[] } {
  const calls: TextGenerationInput[] = [];
  let index = 0;
  return {
    name: 'groq',
    calls,
    async generateText(input) {
      calls.push(input);
      const text =
        typeof responses === 'function' ? responses(input, index) : (responses[index] ?? '');
      index += 1;
      return {
        provider: 'groq',
        model: 'test',
        text,
        usage: {},
      };
    },
  };
}

describe('parseJsonObject', () => {
  it('parses a plain JSON object', () => {
    assert.deepEqual(parseJsonObject('{"approved": true, "feedback": "ok"}'), {
      approved: true,
      feedback: 'ok',
    });
  });

  it('parses fenced JSON', () => {
    assert.deepEqual(parseJsonObject('```json\n{"a": 1}\n```'), { a: 1 });
  });

  it('repairs backtick string values used by models', () => {
    const raw =
      '{"proposedContent": `import { Controller, Get } from \'@nestjs/common\';\n' +
      '@Controller(\'overview\')\nexport class OverviewController {\n' +
      '  @Get(\'ping\')\n  ping() { return { status: \'ok\' }; }\n}`}';
    const parsed = parseJsonObject(raw);
    assert.equal(typeof parsed.proposedContent, 'string');
    assert.match(String(parsed.proposedContent), /@Get\('ping'\)/);
  });

  it('repairs trailing commas', () => {
    assert.deepEqual(parseJsonObject('{"steps": ["a",], "filesLikelyToChange": ["x.ts"],}'), {
      steps: ['a'],
      filesLikelyToChange: ['x.ts'],
    });
  });

  it('does not treat backticks inside JSON strings as template literals', () => {
    const parsed = parseJsonObject('{"note": "use `code` sparingly"}');
    assert.equal(parsed.note, 'use `code` sparingly');
  });

  it('throws when no JSON object is present', () => {
    assert.throws(() => parseJsonObject('not json at all'), /JSON|not valid|did not return/i);
  });

  it('rejects array roots', () => {
    assert.throws(() => parseJsonObject('[1, 2]'), /root must be an object/i);
  });
});

describe('replaceBacktickStrings / repairJsonText', () => {
  it('converts a backtick value to a JSON string', () => {
    const repaired = replaceBacktickStrings('{"x": `hello "world"`}');
    assert.equal(repaired, '{"x": "hello \\"world\\""}');
    assert.deepEqual(JSON.parse(repaired), { x: 'hello "world"' });
  });

  it('repairJsonText extracts the object slice and repairs it', () => {
    const repaired = repairJsonText('Here you go:\n{"a": `b`,}\nThanks');
    assert.deepEqual(JSON.parse(repaired), { a: 'b' });
  });
});

describe('generateJsonObject', () => {
  it('requests json_object response format', async () => {
    const llm = mockLlm(['{"ok": true}']);
    const result = await generateJsonObject(llm, 'return status');
    assert.deepEqual(result, { ok: true });
    assert.equal(llm.calls[0]?.responseFormat, 'json_object');
    assert.match(llm.calls[0]?.systemInstruction ?? '', /double-quoted strings/i);
  });

  it('retries after invalid JSON and succeeds', async () => {
    const llm = mockLlm([
      'Sure, here is the plan with backticks: {"summary": `oops`',
      '{"summary": "fixed", "steps": ["add ping"], "filesLikelyToChange": ["a.ts"]}',
    ]);
    const result = await generateJsonObject(llm, 'plan the change');
    assert.equal(result.summary, 'fixed');
    assert.equal(llm.calls.length, 2);
    assert.match(llm.calls[1]?.message ?? '', /not valid JSON/i);
  });

  it('repairs backtick JSON without needing a retry when possible', async () => {
    const llm = mockLlm([
      '{"proposedContent": `line1\nline2`, "changeType": "MODIFY"}',
    ]);
    const result = await generateJsonObject(llm, 'propose content');
    assert.equal(result.proposedContent, 'line1\nline2');
    assert.equal(result.changeType, 'MODIFY');
    assert.equal(llm.calls.length, 1);
  });

  it('exhausts retries and throws the parse error', async () => {
    const llm = mockLlm(['not json', 'still not', 'nope']);
    await assert.rejects(() => generateJsonObject(llm, 'task'), /JSON|did not return/i);
    assert.equal(llm.calls.length, 3);
  });

  it('does not retry provider errors', async () => {
    const llm: TextGenerationProvider = {
      name: 'groq',
      async generateText() {
        throw new ProviderError('AI provider rate limit exceeded', 'PROVIDER_RATE_LIMIT', 429);
      },
    };
    await assert.rejects(
      () => generateJsonObject(llm, 'task'),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.code, 'PROVIDER_RATE_LIMIT');
        return true;
      },
    );
  });
});
