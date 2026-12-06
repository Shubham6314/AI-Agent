import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  beginSend,
  clearConversation,
  completeSend,
  createInitialChatState,
  failSend,
} from './chat-state';

describe('chat-state', () => {
  it('enters loading state when sending a message', () => {
    const next = beginSend(createInitialChatState(), 'Explain NestJS');
    assert.equal(next.loading, true);
    assert.equal(next.error, null);
    assert.equal(next.messages.length, 1);
    assert.equal(next.messages[0]?.role, 'user');
    assert.equal(next.draft, '');
  });

  it('stores assistant replies on success', () => {
    const sending = beginSend(createInitialChatState(), 'Explain NestJS');
    const done = completeSend(sending, {
      provider: 'gemini',
      model: 'gemini-3.8-flash',
      text: 'NestJS is a framework.',
      usage: {},
    });
    assert.equal(done.loading, false);
    assert.equal(done.messages.length, 2);
    assert.equal(done.messages[1]?.role, 'assistant');
  });

  it('stores error state without clearing prior messages', () => {
    const sending = beginSend(createInitialChatState(), 'Explain NestJS');
    const failed = failSend(sending, 'AI engine is unavailable');
    assert.equal(failed.loading, false);
    assert.equal(failed.error, 'AI engine is unavailable');
    assert.equal(failed.messages.length, 1);
  });

  it('clears the in-memory conversation', () => {
    const sending = beginSend(createInitialChatState(), 'Explain NestJS');
    const cleared = clearConversation();
    assert.equal(cleared.messages.length, 0);
    assert.equal(sending.messages.length, 1);
  });
});
