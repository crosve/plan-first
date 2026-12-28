'use strict';
/** Unit tests for scripts/lib/shell/powershell.js */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { lib } = require('../../helpers');

const { classifyPs } = lib('shell/powershell');
const ps = (s) => {
  const [name, ...args] = s.split(' ');
  return classifyPs(name.toLowerCase(), args);
};

describe('shell/powershell.js', () => {
  test('read-only cmdlets', () => {
    for (const c of ['Get-ChildItem', 'gci', 'Get-Content', 'Select-String', 'Test-Path', 'Get-Location', 'Format-Table', 'Out-Null', 'ConvertFrom-Json']) assert.equal(ps(c)?.cat, 'read', c);
  });

  test('recursive deletes and disk tools are destructive', () => {
    for (const c of ['Remove-Item -Recurse x', 'ri -r x', 'del -Rec x', 'rm -recurse x', 'Remove-Item x -Recurse:$true', 'rd /s /q x', 'rmdir /S x', 'erase /s x', 'Format-Volume -DriveLetter D', 'Clear-Disk 1']) {
      assert.ok(ps(c)?.risky, c);
    }
    assert.equal(ps('Remove-Item x')?.risky, undefined);
    assert.equal(ps('Remove-Item x')?.cat, 'build');
  });

  test('everything else is left to the general rules', () => {
    for (const c of ['Set-Content x y', 'git push', 'npm test']) assert.equal(ps(c), null, c);
  });
});
