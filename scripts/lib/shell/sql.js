'use strict';
/** Spots destructive SQL (DROP, TRUNCATE, DELETE without WHERE...) in commands and files. */

const fs = require('fs');
const path = require('path');

function destructiveSql(text) {
  const t = String(text || '')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|\s)--(\s[^\n]*|$)/gm, ' ')
    .replace(/(^|\s)#\s[^\n]*/gm, ' ');
  if (/\bdrop\s+(table|database|schema|index|view|materialized\s+view|collection|keyspace|user|role|owned)\b/i.test(t)) return 'DROP deletes database objects and their data';
  if (/\btruncate\s+(table\s+)?["'`[]?\w/i.test(t)) return 'TRUNCATE empties a table';
  if (/\balter\s+table\b[^;]*\bdrop\b/i.test(t)) return 'ALTER TABLE ... DROP deletes a column and its data';
  if (/\b(flushall|flushdb)\b/i.test(t)) return 'FLUSHALL/FLUSHDB deletes every key';
  if (/\.dropDatabase\s*\(|\.drop\s*\(\s*\)|\.(deleteMany|remove)\s*\(\s*(\{\s*\})?\s*\)/.test(t)) return 'this deletes a whole collection';
  for (const stmt of t.split(';')) {
    if (/\bdelete\s+from\b/i.test(stmt) && !/\bwhere\b/i.test(stmt)) return 'DELETE without WHERE empties a table';
    if (/\bupdate\s+[\w."`[\]]+\s+set\b/i.test(stmt) && !/\bwhere\b/i.test(stmt)) return 'UPDATE without WHERE overwrites every row';
  }
  return null;
}

/**
 * Analyse a whole shell command. Returns its segments with a category each
 * (read, test, git-local, build, push), plus everything risky, outward or
 * protected that was found anywhere in it, including inside $( ), bash -c,
 * eval, package scripts and git aliases.
 */
function sqlFilesFromWords(words) {
  const files = [];
  words.forEach((wd, k) => {
    if (['-f', '--file', '-i', '--init', '--input'].includes(wd) && words[k + 1]) files.push(words[k + 1]);
    const m = /^--(file|init|input)=(.+)$/.exec(wd);
    if (m) files.push(m[2]);
    const r = /(^|\s)\.read\s+(\S+)/.exec(wd);
    if (r) files.push(r[2]);
    if (wd === '.read' && words[k + 1]) files.push(words[k + 1]);
  });
  return files;
}

function scanSqlFiles(files, opts, res) {
  for (const f of files) {
    try {
      const abs = path.resolve(opts.cwd || process.cwd(), f);
      const st = fs.statSync(abs);
      if (st.isFile() && st.size < 4 * 1024 * 1024) {
        const why = destructiveSql(fs.readFileSync(abs, 'utf8'));
        if (why) res.risky.push(`${why} (in ${f})`);
      }
    } catch (_) {
      /* unreadable file: nothing to scan */
    }
  }
}

function sqlIsReadOnly(text) {
  const stmts = String(text).split(';').map((s) => s.trim()).filter(Boolean);
  if (!stmts.length) return true;
  return stmts.every((s) => /^(select|with|explain|show|describe|desc|values|table)\b/i.test(s) && !/\b(insert|update|delete|merge|alter|create|drop|truncate|grant|revoke)\b/i.test(s)) ||
    stmts.every((s) => /^pragma\b/i.test(s) && !s.includes('='));
}

module.exports = {
  destructiveSql,
  sqlFilesFromWords,
  scanSqlFiles,
  sqlIsReadOnly,
};
