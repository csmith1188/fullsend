import { formatQuizMarkdown, parseQuizMarkdown, parseInlineMarkdown } from '../public/src/markdown.js';

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function assertEq(got, expected, label) {
  if (got !== expected) {
    throw new Error(`${label}\n exp: ${JSON.stringify(expected)}\n got: ${JSON.stringify(got)}`);
  }
}

const plainCases = [
  ['**bold** and *italic*', 'bold and italic'],
  ['Use `x = 1` here', 'Use x = 1 here'],
  ['# Heading\n\nParagraph', 'Heading\n\nParagraph'],
  ['- one\n- two', '• one\n• two'],
  ['1. a\n2. b', '1. a\n2. b'],
  ['```js\nconst x = 1;\n```', 'const x = 1;'],
  ['[link](http://x.com) and ![alt](img.png)', 'link and alt'],
  ['A &lt; B &amp; C', 'A < B & C'],
  ['<p>Hello <strong>world</strong></p>', '<p>Hello <strong>world</strong></p>'],
  ['Use a &lt;div&gt; tag', 'Use a <div> tag'],
  ['| A | B |\n| --- | --- |\n| 1 | 2 |', 'A  |  B\n1  |  2'],
  ['> quoted', 'quoted'],
  [
    'What does this print?\n\n```python\nprint(2 ** 3)\n```\n\nPick one.',
    'What does this print?\n\nprint(2 ** 3)\n\nPick one.',
  ],
];

for (const [input, expected] of plainCases) {
  assertEq(formatQuizMarkdown(input), expected, `plain: ${input}`);
}

const inline = parseInlineMarkdown('A **bold** and `code` plus *ital*');
assert(inline.some((r) => r.bold && r.text === 'bold'), 'bold run missing');
assert(inline.some((r) => r.code && r.text === 'code'), 'code run missing');
assert(inline.some((r) => r.italic && r.text === 'ital'), 'italic run missing');

const nested = parseInlineMarkdown('**bold `code` still**');
assert(nested.some((r) => r.bold && r.code && r.text === 'code'), 'bold+code nested missing');

const doc = parseQuizMarkdown('# Title\n\nUse `x`\n\n```\nblock\n```\n\n- item');
assert(doc.blocks.some((b) => b.type === 'heading'), 'heading block missing');
assert(doc.blocks.some((b) => b.type === 'code'), 'code block missing');
assert(doc.blocks.some((b) => b.type === 'list'), 'list block missing');
assert(doc.blocks.some((b) => b.type === 'paragraph' && b.runs.some((r) => r.code)), 'inline code in paragraph missing');

console.log(`all ${plainCases.length} plain + rich cases passed`);
