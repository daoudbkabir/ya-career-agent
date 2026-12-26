export function shouldAppendUserPrompt(history, prompt) {
  const last = history.at(-1);
  return !(last?.role === 'user' && last.content === prompt);
}
