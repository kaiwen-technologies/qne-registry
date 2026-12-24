// Descriptions use a small Markdown subset. Instead of parsing Markdown, ban
// every construct that could carry HTML, an image or a non-https target:
// inline links need "](", reference definitions "]:", raw HTML and autolinks "<".
const RULES = [
  [/<[A-Za-z/!?]/, 'raw HTML and <autolinks> are not allowed'],
  [/!\[/, 'images are not allowed; use listing screenshots'],
  [/\]\((?!https:\/\/)/, 'links must start with https://'],
  [/\]:/, 'reference-style links are not allowed'],
  [/(javascript|vbscript|data|file|mailto|xmpp):(?=\S)/i, 'this URL scheme is not allowed'],
  [/(http|ftp):\/\//i, 'http:// and ftp:// links are not allowed'],
  // GFM links www. after "_", "*" or "~" too, so no word boundary is assumed.
  [/(?<!https:\/\/)www\./i, 'write https:// before www.'],
  [/[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]@[A-Za-z0-9_-]+\.[A-Za-z0-9_-]|<[^\s<>]*@[^\s<>]*>/, 'email addresses become links and are not allowed'],
];

/** @param {Buffer} bytes @returns {string[]} */
export function markdownProblems(bytes) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return ['not valid UTF-8'];
  }
  return RULES.filter(([pattern]) => /** @type {RegExp} */ (pattern).test(text)).map(([, message]) => String(message));
}
