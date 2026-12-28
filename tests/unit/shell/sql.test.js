'use strict';
/** Unit tests for scripts/lib/shell/sql.js */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { lib, blankRes, tmp } = require('../../helpers');

const { destructiveSql, sqlIsReadOnly, sqlFilesFromWords, scanSqlFiles } = lib('shell/sql');

describe('shell/sql.js', () => {
  test('destructive statements', () => {
    for (const s of ['DROP TABLE users', 'drop database app', 'DROP/**/TABLE users', 'TRUNCATE users', 'truncate table "x"', 'ALTER TABLE u DROP COLUMN x', 'FLUSHALL', 'db.dropDatabase()', 'db.users.drop()', 'db.users.deleteMany({})', 'DELETE FROM users', 'DELETE FROM users /* where */', 'DELETE FROM users -- where id = 1', 'UPDATE users SET admin = 1']) {
      assert.ok(destructiveSql(s), s);
    }
    for (const s of ['SELECT * FROM users', 'DELETE FROM users WHERE id = 1', 'UPDATE users SET a = 1 WHERE id = 2', 'INSERT INTO x VALUES (1)', 'CREATE TABLE x (id int)', 'psql --command "SELECT 1"', '']) {
      assert.equal(destructiveSql(s), null, s);
    }
  });

  test('read-only SQL', () => {
    assert.ok(sqlIsReadOnly('SELECT 1; WITH x AS (SELECT 1) SELECT * FROM x; EXPLAIN SELECT 1'));
    assert.ok(sqlIsReadOnly('PRAGMA table_info(x)'));
    assert.ok(sqlIsReadOnly(''));
    assert.ok(!sqlIsReadOnly('SELECT 1; DELETE FROM x'));
    assert.ok(!sqlIsReadOnly('WITH x AS (DELETE FROM y RETURNING *) SELECT * FROM x'));
    assert.ok(!sqlIsReadOnly('PRAGMA journal_mode = WAL'));
  });

  test('SQL files named in a database command', () => {
    assert.deepEqual(sqlFilesFromWords(['psql', '-f', 'a.sql', '--file=b.sql', '--init', 'c.sql']), ['a.sql', 'b.sql', 'c.sql']);
    assert.deepEqual(sqlFilesFromWords(['sqlite3', 'db', '.read d.sql']), ['d.sql']);
    assert.deepEqual(sqlFilesFromWords(['sqlite3', 'db', '.read', 'e.sql']), ['e.sql']);
  });

  test('scanning SQL files', () => {
    const dir = tmp('pf-sql-');
    fs.writeFileSync(path.join(dir, 'drop.sql'), 'DROP TABLE users;');
    fs.writeFileSync(path.join(dir, 'ok.sql'), 'SELECT 1;');
    const res = blankRes();
    scanSqlFiles(['drop.sql', 'ok.sql', 'missing.sql'], { cwd: dir }, res);
    assert.equal(res.risky.length, 1);
    assert.match(res.risky[0], /in drop\.sql/);
  });
});
