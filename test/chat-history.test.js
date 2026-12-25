import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldAppendUserPrompt } from '../public/chat-history.js';

test('retrying or resubmitting a failed or stopped prompt does not duplicate its history entry', () => {
  const history = [{ role: 'user', content: 'Need scholarship help' }];
  assert.equal(shouldAppendUserPrompt(history, 'Need scholarship help'), false);
  assert.equal(shouldAppendUserPrompt(history, 'Need CV help'), true);
  assert.equal(shouldAppendUserPrompt([...history, { role: 'assistant', content: 'Here are steps' }], 'Need scholarship help'), true);
});
