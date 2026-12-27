// Strict JSON reading. JSON.parse keeps the last of two equal keys, so a
// reviewer and the parser could see different values; reject that, as well as
// invalid UTF-8, half characters, a byte order mark and excessive nesting.

/**
 * @param {Uint8Array} bytes
 * @param {{ maxBytes?: number, integers?: boolean }} [options] `integers` refuses 1.0 and 1e3, which
 *   Rust does not read as whole numbers
 * @returns {any}
 */
export function parseStrictJson(bytes, { maxBytes = 256 * 1024, integers = false } = {}) {
  if (bytes.length > maxBytes) throw new Error(`JSON is larger than ${maxBytes} bytes`);
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  const value = JSON.parse(text);
  scan(text, integers);
  return value;
}

/** Runs only on text that already parsed, so it can be a simple tokenizer. */
function scan(text, integers) {
  /** @type {(Set<string> | null)[]} */
  const stack = [];
  const token = /"(?:[^"\\]|\\.)*"|[{}[\]]|-?\d[\d.eE+-]*/g;
  for (let match; (match = token.exec(text));) {
    const t = match[0];
    if (t === '{' || t === '[') {
      stack.push(t === '{' ? new Set() : null);
      if (stack.length > 64) throw new Error('JSON is nested too deeply');
    } else if (t === '}' || t === ']') stack.pop();
    else if (t[0] !== '"') {
      if (integers && !/^(0|-?[1-9]\d*)$/.test(t)) throw new Error(`not written as a whole number: ${t}`);
    } else {
      const string = JSON.parse(t);
      if (!string.isWellFormed()) throw new Error('a string holds half a character');
      const keys = stack.at(-1);
      let next = token.lastIndex;
      while (/\s/.test(text[next] ?? '')) next++;
      if (keys && text[next] === ':') {
        if (keys.has(string)) throw new Error(`duplicate JSON key: ${t}`);
        keys.add(string);
      }
    }
  }
}
