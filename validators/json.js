// Strict JSON reading. JSON.parse keeps the last of two equal keys, so a
// reviewer and the parser could see different values; reject that, as well as
// invalid UTF-8, a byte order mark and excessive nesting.

/**
 * @param {Uint8Array} bytes
 * @param {{ maxBytes?: number }} [options]
 * @returns {any}
 */
export function parseStrictJson(bytes, { maxBytes = 256 * 1024 } = {}) {
  if (bytes.length > maxBytes) throw new Error(`JSON is larger than ${maxBytes} bytes`);
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  const value = JSON.parse(text);
  scan(text);
  return value;
}

/** Runs only on text that already parsed, so it can be a simple tokenizer. */
function scan(text) {
  /** @type {(Set<string> | null)[]} */
  const stack = [];
  const token = /"(?:[^"\\]|\\.)*"|[{}[\]]/g;
  for (let match; (match = token.exec(text));) {
    const t = match[0];
    if (t === '{' || t === '[') {
      stack.push(t === '{' ? new Set() : null);
      if (stack.length > 64) throw new Error('JSON is nested too deeply');
    } else if (t === '}' || t === ']') stack.pop();
    else {
      const keys = stack.at(-1);
      let next = token.lastIndex;
      while (/\s/.test(text[next] ?? '')) next++;
      if (keys && text[next] === ':') {
        const key = JSON.parse(t);
        if (keys.has(key)) throw new Error(`duplicate JSON key: ${t}`);
        keys.add(key);
      }
    }
  }
}
