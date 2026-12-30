'use strict';
/** Unit tests for scripts/lib/markdown.js */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { lib } = require('../helpers');

const { renderMarkdown: md, inline, esc, slug } = lib('markdown');

describe('markdown.js', () => {
  test('escapes everything: plan text can never become HTML or script', () => {
    assert.equal(esc(`<a href="x">'&`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;');
    const out = md('Hi <script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n| a |\n|---|\n| <b>x</b> |\n\n`<i>`');
    assert.ok(!/<script|<img|<b>|<i>/.test(out), out);
    assert.match(out, /&lt;script&gt;/);
  });

  test('only http(s) links are clickable; others are shown as text', () => {
    assert.match(inline('[docs](https://example.com/a?b=1&c=2)'), /<a href="https:\/\/example.com\/a\?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">docs<\/a>/);
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'docs/plans/x.md', '//evil.example']) {
      const out = inline(`[x](${bad})`);
      assert.ok(!/<a /.test(out), `${bad}: ${out}`);
    }
    assert.ok(!/<a /.test(inline('[x](https://ok.example" onmouseover="alert(1))')));
  });

  test('inline markup: bold, italics, code, strikethrough, NEEDS ANSWER', () => {
    assert.equal(inline('**b** and *i* and _j_ and ~~s~~'), '<strong>b</strong> and <em>i</em> and <em>j</em> and <del>s</del>');
    assert.equal(inline('snake_case_name and 2*3*4'), 'snake_case_name and 2*3*4');
    assert.equal(inline('`**not bold** <x>`'), '<code>**not bold** &lt;x&gt;</code>');
    assert.match(inline('Keep it? [NEEDS ANSWER]'), /<mark class="needs">NEEDS ANSWER<\/mark>/);
    assert.equal(inline('a \u00000\u0000 b'), 'a 0 b', 'placeholder characters in the text are dropped');
  });

  test('headings get ids and can be shifted down', () => {
    assert.equal(md('## What you will get'), '<h2 id="what-you-will-get">What you will get</h2>');
    assert.equal(md('### Sub', { shift: 1 }), '<h4 id="sub">Sub</h4>');
    assert.equal(md('###### Deep', { shift: 3 }), '<h6 id="deep">Deep</h6>');
    assert.equal(slug('!!!'), 'section');
  });

  test('lists: nested, numbered, checkboxes, continuation lines and blank lines', () => {
    const out = md('- a\n  - b\n- c\n  more\n\n- d\n\n1. one\n2. two\n\n3. three\n\n5. five');
    assert.equal(out, '<ul><li>a<ul><li>b</li></ul></li><li>c<br>more</li><li>d</li></ul><ol><li>one</li><li>two</li><li>three</li><li>five</li></ol>');
    assert.match(md('7. seven'), /<ol start="7">/);
    assert.match(md('- [x] done\n- [ ] todo'), /<span class="box done" aria-label="done">&#10003;<\/span> done.*<span class="box" aria-label="not done"><\/span> todo/);
    assert.equal(md('- a\n1. b'), '<ul><li>a</li></ul><ol><li>b</li></ol>');
    assert.equal(md('- a\n    - b\n  - c'), '<ul><li>a<ul><li>b</li></ul><ul><li>c</li></ul></li></ul>');
  });

  test('tables, with escaped pipes and pipes inside code', () => {
    const out = md('| Who | Can |\n|---|:---:|\n| a \\| b | `x|y` |\n|  |  |\nafter');
    assert.match(out, /<th>Who<\/th><th>Can<\/th>/);
    assert.match(out, /<td>a \| b<\/td><td><code>x\|y<\/code><\/td>/);
    assert.equal((out.match(/<tr>/g) || []).length, 2, 'the empty template row is dropped');
    assert.match(out, /<p>after<\/p>/);
    assert.match(md('| a | b |\n|---|---|\n| 1 |'), /<td>1<\/td><td><\/td>/);
  });

  test('code blocks, quotes, rules, comments and paragraphs', () => {
    assert.equal(md('```sql\nDROP <x>;\n## not a heading\n```'), '<pre><code>DROP &lt;x&gt;;\n## not a heading</code></pre>');
    assert.equal(md('~~~\nx\n~~~'), '<pre><code>x</code></pre>');
    assert.equal(md('```\nunclosed'), '<pre><code>unclosed</code></pre>');
    assert.equal(md('> quoted **bold**\n> more'), '<blockquote><p>quoted <strong>bold</strong><br>more</p></blockquote>');
    assert.equal(md('---'), '<hr>');
    assert.equal(md('<!-- hidden\nhelp -->\nshown'), '<p>shown</p>');
    assert.equal(md('<!-- never closed\nhidden'), '');
    assert.equal(md('line one\nline two\r\n\r\nnext'), '<p>line one<br>line two</p>\n<p>next</p>');
    assert.equal(md('text\n## Head'), '<p>text</p>\n<h2 id="head">Head</h2>');
    assert.equal(md('text\n| a |\n|---|\n| b |').split('\n')[0], '<p>text</p>');
  });
});
