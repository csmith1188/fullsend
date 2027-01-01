// Keep Vue from treating documentation placeholders and currency as templates or math.
// Root MECHANICS.md uses `<Vehicle>`, `<id>`, and `$2,500`. Those stay readable in the
// canonical files; this plugin only changes how VitePress compiles them.

const ALLOWED_TAGS = new Set([
  'a', 'abbr', 'b', 'blockquote', 'br', 'code', 'dd', 'details', 'div', 'dl', 'dt',
  'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'kbd', 'li', 'ol', 'p',
  'pre', 'span', 'strong', 'sub', 'summary', 'sup', 'table', 'tbody', 'td', 'th',
  'thead', 'tr', 'ul', 'clientonly', 'mermaidiagram', 'demoframe',
  'terrainresistancedemo', 'hillclimbdemo', 'integritydemo', 'softcapdemo',
  'partprogressiondemo', 'drivetraindemo', 'driftdemo', 'airbornedemo',
  'groovedemo', 'boostdemo', 'aitablesdemo', 'aidecisiondemo', 'mapchunkdemo',
]);

function tagName(html) {
  const match = String(html).match(/^<\/?\s*([A-Za-z][\w:-]*)/);
  return match ? match[1].toLowerCase() : '';
}

function escapeHtml(html) {
  return String(html)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeUnknownHtml(html) {
  const text = String(html);
  if (text.startsWith('<!--')) return text;
  const name = tagName(text);
  if (!name || ALLOWED_TAGS.has(name)) return text;
  return escapeHtml(text);
}

export function markdownCompat(md) {
  const defaultHtmlInline = md.renderer.rules.html_inline
    || ((tokens, idx) => tokens[idx].content);
  const defaultHtmlBlock = md.renderer.rules.html_block
    || ((tokens, idx) => tokens[idx].content);

  md.renderer.rules.html_inline = (tokens, idx, options, env, self) => (
    escapeUnknownHtml(defaultHtmlInline(tokens, idx, options, env, self))
  );
  md.renderer.rules.html_block = (tokens, idx, options, env, self) => (
    escapeUnknownHtml(defaultHtmlBlock(tokens, idx, options, env, self))
  );

  const parse = md.parse.bind(md);
  md.parse = (src, env) => parse(String(src).replace(/(^|[^\\$])\$(\d)/g, '$1\\$$$2'), env);
}
