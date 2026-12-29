import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('chat presentation provides visible keyboard focus and reduced motion', async () => {
  const [chat, embed] = await Promise.all([
    readFile(new URL('../public/index.css', import.meta.url), 'utf8'),
    readFile(new URL('../public/embed.css', import.meta.url), 'utf8')
  ]);
  assert.match(chat, /button:focus-visible/);
  assert.match(chat, /textarea:focus-visible/);
  assert.match(embed, /button:focus-visible/);
  for (const css of [chat, embed]) assert.match(css, /prefers-reduced-motion\s*:\s*reduce/);
  assert.match(chat, /max-width:\s*360px/);
  assert.match(embed, /max-height:\s*430px/);
});