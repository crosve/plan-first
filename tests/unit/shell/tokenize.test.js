'use strict';
/** Unit tests for scripts/lib/shell/tokenize.js */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { lib } = require('../../helpers');

const { tokenize } = lib('shell/tokenize');
const words = (src, ps) => tokenize(src, ps).segments.map((s) => s.words);

describe('shell/tokenize.js', () => {
  test('quotes and escapes join into single words', () => {
    assert.deepEqual(words(`a 'b c' "d e" f\\ g`), [['a', 'b c', 'd e', 'f g']]);
    assert.deepEqual(words(`r""m -rf x`), [['rm', '-rf', 'x']]);
    assert.deepEqual(words(`"say \\"hi\\""`), [['say "hi"']]);
    assert.deepEqual(words('a \\\nb'), [['a', 'b']], 'line continuation');
  });

  test('operators split commands and are recorded', () => {
    const t = tokenize('a; b && c || d | e |& f & g\nh');
    assert.deepEqual(t.segments.map((s) => s.words[0]), ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
    assert.deepEqual(t.segments.map((s) => s.after), [';', '&&', '||', '|', '|&', '&', ';', null]);
    assert.deepEqual([...t.ops].sort(), ['&', '&&', ';', '|', '|&', '||'].sort());
  });

  test('case-statement ;; is one separator', () => {
    assert.deepEqual(words('a;; b'), [['a'], ['b']]);
  });

  test('redirects, file descriptors and duplication', () => {
    const r = (src) => tokenize(src).segments[0].redirects.map((x) => `${x.fd || ''}${x.op}${x.target}`);
    assert.deepEqual(r('a > out >> app 2>err <in'), ['>out', '>>app', '2>err', '<in']);
    assert.deepEqual(r('a 2>&1 >&2 >&-'), ['2>&&1', '>&&2', '>&&-']);
    assert.deepEqual(r('a &> both &>> both2 >| clobber <> rw'), ['&>both', '&>>both2', '>|clobber', '<>rw']);
    assert.deepEqual(r('a >& file'), ['&>file'], '>& file means stdout and stderr to a file');
    assert.deepEqual(r('a <<< "here string"'), ['<<<here string']);
  });

  test('a redirect with no target is an error', () => {
    assert.match(tokenize('echo hi >').error, /no target/);
  });

  test('here-documents keep their body out of the command', () => {
    const t = tokenize("cat <<'EOF' > f\nrm -rf /\nEOF\nls");
    assert.deepEqual(t.segments.map((s) => s.words), [['cat'], ['ls']]);
    assert.deepEqual(t.segments[0].heredocs, ['rm -rf /']);
    const tabs = tokenize('cat <<-END\n\tline\n\tEND\necho done');
    assert.deepEqual(tabs.segments[0].heredocs, ['\tline']);
    assert.deepEqual(tabs.segments[1].words, ['echo', 'done']);
  });

  test('substitutions are captured for checking', () => {
    assert.deepEqual(tokenize('echo $(whoami) `id` "x $(date)"').substs, ['whoami', 'id', 'date']);
    assert.deepEqual(tokenize('echo $(a $(b))').substs, ['a $(b)']);
    assert.deepEqual(tokenize('diff <(ls a) >(cat)').substs, ['ls a', 'cat']);
    assert.deepEqual(tokenize('echo $((1 + 2))').substs, ['(1 + 2)']);
    assert.deepEqual(tokenize('echo "`id`"').substs, ['id']);
  });

  test('a here-doc inside $( ) may contain quotes and parentheses', () => {
    const t = tokenize(`git commit -m "$(cat <<'EOF'\nIt's done (finally)\nEOF\n)"`);
    assert.equal(t.error, null);
    assert.equal(t.substs.length, 1);
    assert.deepEqual(t.segments[0].words, ['git', 'commit', '-m', '$(…)']);
  });

  test('comments are ignored, but # inside a word is not a comment', () => {
    assert.deepEqual(words('ls # rm -rf /'), [['ls']]);
    assert.deepEqual(words('echo a#b'), [['echo', 'a#b']]);
  });

  test('subshells and brace groups split into commands', () => {
    assert.deepEqual(words('(cd x && ls)'), [['cd', 'x'], ['ls']]);
    assert.deepEqual(words('{ ls; pwd; }'), [['ls'], ['pwd']]);
    assert.deepEqual(words('(git push)'), [['git', 'push']], 'a ) right after a word still ends it');
    assert.deepEqual(words('echo a(b'), [['echo', 'a'], ['b']]);
    assert.deepEqual(words('find . -exec ls {} +'), [['find', '.', '-exec', 'ls', '{}', '+']]);
  });

  test('unclosed quotes and substitutions are errors, not guesses', () => {
    for (const src of [`echo 'x`, 'echo "x', 'echo $(x', 'echo `x', 'echo "$(x"', 'echo "`x"', 'diff <(ls']) {
      assert.ok(tokenize(src).error, src);
    }
  });

  test('PowerShell mode: backtick escapes, $( ) is still a substitution', () => {
    assert.deepEqual(words('Write-Output a`"b', true), [['Write-Output', 'a"b']]);
    assert.deepEqual(words('Write-Output "a`"b"', true), [['Write-Output', 'a"b']]);
    assert.deepEqual(tokenize('echo $(Get-Date)', true).substs, ['Get-Date']);
  });

  test('brace expansion works like bash (and only on unquoted braces)', () => {
    assert.deepEqual(words('git {push,}'), [['git', 'push']]);
    assert.deepEqual(words('{git,push} x'), [['git', 'push', 'x']]);
    assert.deepEqual(words('mkdir -p src/{a,b/{c,d}}'), [['mkdir', '-p', 'src/a', 'src/b/c', 'src/b/d']]);
    assert.deepEqual(words('cp f{,.bak}'), [['cp', 'f', 'f.bak']]);
    assert.deepEqual(words('echo {1..3} {c..a} {0..10..5}'), [['echo', '1', '2', '3', 'c', 'b', 'a', '0', '5', '10']]);
    assert.deepEqual(words('echo "{a,b}" \\{a,b\\} ${HOME} {} {x} {a..b..c}'), [['echo', '{a,b}', '{a,b}', '${HOME}', '{}', '{x}', '{a..b..c}']]);
    assert.deepEqual(words('echo {1..99999}')[0].length, 2, 'too many results: kept as written');
    assert.match(tokenize('echo > {a,b}').error, /several files/);
    assert.deepEqual(words('echo {a,b}', true), [['echo', '{a,b}']], 'PowerShell has no brace expansion');
  });

  test('unquoted wildcards are marked', () => {
    const t = tokenize('git pus? *.js "*.md" a[bc] [ x ]');
    assert.deepEqual([...t.segments[0].globWords].sort(), ['*.js', 'a[bc]', 'pus?']);
  });
});
