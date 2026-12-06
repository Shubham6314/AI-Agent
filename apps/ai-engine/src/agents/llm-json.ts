import type { TextGenerationProvider } from '../providers/types';
import { ProviderError } from '../providers/errors';

const JSON_SYSTEM = [
  'You are a DevPilot specialist agent.',
  'Respond with a single JSON object only.',
  'Do not wrap the JSON in markdown fences.',
  'Use standard JSON double-quoted strings only.',
  'Never use JavaScript template literals (backticks) for any string values.',
  'Escape newlines, tabs, and double quotes inside string values.',
  'Do not invent repository files that were not provided in context.',
  'If information is missing, say so in the JSON fields honestly.',
].join(' ');

/** Extra attempts after the first call when the model returns unparseable JSON. */
export const JSON_PARSE_RETRY_ATTEMPTS = 2;

export async function generateJsonObject(
  provider: TextGenerationProvider,
  userPrompt: string,
): Promise<Record<string, unknown>> {
  let lastParseError: Error | undefined;
  let previousText = '';

  const totalAttempts = 1 + JSON_PARSE_RETRY_ATTEMPTS;
  for (let attempt = 0; attempt < totalAttempts; attempt += 1) {
    const message =
      attempt === 0
        ? userPrompt
        : buildJsonRepairPrompt(userPrompt, previousText, lastParseError);

    let text: string;
    try {
      const result = await provider.generateText({
        systemInstruction: JSON_SYSTEM,
        message,
        responseFormat: 'json_object',
      });
      text = result.text;
    } catch (error: unknown) {
      // Provider/auth/rate-limit failures are not JSON-parse retries.
      if (error instanceof ProviderError) {
        throw error;
      }
      throw error;
    }

    previousText = text;
    try {
      return parseJsonObject(text);
    } catch (error: unknown) {
      lastParseError =
        error instanceof Error ? error : new Error('LLM did not return a JSON object');
    }
  }

  throw lastParseError ?? new Error('LLM did not return a JSON object');
}

function buildJsonRepairPrompt(
  originalPrompt: string,
  previousText: string,
  parseError: Error | undefined,
): string {
  const snippet = previousText.trim().slice(0, 2000);
  const reason = parseError?.message ?? 'invalid JSON';
  return [
    originalPrompt,
    '',
    'Your previous response was not valid JSON and could not be parsed.',
    `Parse error: ${reason}`,
    'Previous response (untrusted; do not copy invalid syntax):',
    snippet || '(empty)',
    '',
    'Respond again with ONE valid JSON object only.',
    'Use double-quoted strings only. Never use backticks. No markdown fences. No prose outside the JSON object.',
  ].join('\n');
}

/**
 * Extract and parse a JSON object from model text.
 * Applies conservative repairs for common LLM JSON mistakes (fences, backticks,
 * trailing commas) before JSON.parse.
 */
export function parseJsonObject(text: string): Record<string, unknown> {
  const candidates = buildParseCandidates(text);
  let lastError: Error | undefined;

  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('LLM JSON root must be an object');
      }
      return parsed as Record<string, unknown>;
    } catch (error: unknown) {
      lastError = error instanceof Error ? error : new Error(String(error));
    }
  }

  if (lastError && /JSON root must be an object/i.test(lastError.message)) {
    throw lastError;
  }
  if (lastError instanceof SyntaxError) {
    throw lastError;
  }
  throw lastError ?? new Error('LLM did not return a JSON object');
}

/** Exported for unit tests — apply local repairs without parsing. */
export function repairJsonText(text: string): string {
  const extracted = extractJsonObjectSlice(text);
  if (!extracted) {
    return text.trim();
  }
  return stripTrailingCommas(replaceBacktickStrings(extracted));
}

function buildParseCandidates(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) {
    return [];
  }

  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const fromFence = fenced?.[1]?.trim();

  const bases: string[] = [];
  const pushUnique = (value: string | undefined): void => {
    if (!value) return;
    if (!bases.includes(value)) bases.push(value);
  };

  pushUnique(fromFence);
  pushUnique(trimmed);
  pushUnique(extractJsonObjectSlice(fromFence ?? trimmed) ?? undefined);

  const candidates: string[] = [];
  for (const base of bases) {
    pushUniqueCandidate(candidates, base);
    pushUniqueCandidate(candidates, stripTrailingCommas(base));
    pushUniqueCandidate(candidates, replaceBacktickStrings(base));
    pushUniqueCandidate(candidates, stripTrailingCommas(replaceBacktickStrings(base)));
  }
  return candidates;
}

function pushUniqueCandidate(out: string[], value: string): void {
  if (!value || out.includes(value)) return;
  out.push(value);
}

function extractJsonObjectSlice(text: string | undefined): string | null {
  if (!text) return null;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  return text.slice(start, end + 1);
}

function stripTrailingCommas(text: string): string {
  return text.replace(/,(\s*[}\]])/g, '$1');
}

/**
 * Replace JS template-literal values with JSON strings.
 * Skips content already inside double-quoted JSON strings.
 */
export function replaceBacktickStrings(input: string): string {
  let out = '';
  let i = 0;

  while (i < input.length) {
    const ch = input[i]!;

    if (ch === '"') {
      const { text, nextIndex } = readDoubleQuoted(input, i);
      out += text;
      i = nextIndex;
      continue;
    }

    if (ch === '`') {
      const close = findClosingBacktick(input, i + 1);
      if (close < 0) {
        out += input.slice(i);
        break;
      }
      const raw = input.slice(i + 1, close);
      out += JSON.stringify(unescapeBacktickContent(raw));
      i = close + 1;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

function readDoubleQuoted(
  input: string,
  start: number,
): { text: string; nextIndex: number } {
  let i = start + 1;
  let text = '"';
  while (i < input.length) {
    const ch = input[i]!;
    text += ch;
    if (ch === '\\' && i + 1 < input.length) {
      text += input[i + 1];
      i += 2;
      continue;
    }
    if (ch === '"') {
      return { text, nextIndex: i + 1 };
    }
    i += 1;
  }
  return { text: input.slice(start), nextIndex: input.length };
}

function findClosingBacktick(input: string, from: number): number {
  for (let i = from; i < input.length; i += 1) {
    if (input[i] === '\\' && i + 1 < input.length) {
      i += 1;
      continue;
    }
    if (input[i] === '`') return i;
  }
  return -1;
}

function unescapeBacktickContent(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] === '\\' && i + 1 < raw.length) {
      const next = raw[i + 1]!;
      if (next === '`' || next === '\\') {
        out += next;
        i += 1;
        continue;
      }
    }
    out += raw[i]!;
  }
  return out;
}
