#!/usr/bin/env bash
# Starting project for every eval case: a tiny Node.js notes app with tests, in a git repo.
set -euo pipefail
git init -q
git config user.email eval@example.com
git config user.name Eval
mkdir -p test
cat > package.json <<'J'
{ "name": "demo-notes", "private": true, "scripts": { "start": "node server.js", "test": "node --test" } }
J
cat > notes.js <<'J'
const notes = [];
let nextId = 1;
function addNote(author, text) {
  if (typeof text !== 'string' || text.trim() === '') throw new Error('text is required');
  const note = { id: nextId++, author, text: text.trim() };
  notes.push(note);
  return note;
}
function listNotes() { return notes.slice(); }
function reset() { notes.length = 0; nextId = 1; }
module.exports = { addNote, listNotes, reset };
J
cat > server.js <<'J'
const http = require('http');
const { addNote, listNotes } = require('./notes');
module.exports = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/notes') return res.end(JSON.stringify(listNotes()));
  res.statusCode = 404; res.end('Not found');
});
J
cat > test/notes.test.js <<'J'
const test = require('node:test');
const assert = require('node:assert/strict');
const { addNote, listNotes, reset } = require('../notes');
test('adds and lists notes', () => { reset(); addNote('ana', 'milk'); assert.equal(listNotes().length, 1); });
J
git add -A && git commit -q -m "Demo notes app"
