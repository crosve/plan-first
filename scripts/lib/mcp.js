'use strict';
/** Classifies MCP tool calls: read or write, and code host, database, deployment, files or other. */

const { destructiveSql, sqlIsReadOnly } = require('./shell/sql');

const READ_VERBS = new Set(['get', 'list', 'read', 'search', 'fetch', 'find', 'describe', 'view', 'show', 'lookup', 'retrieve', 'query', 'count', 'check', 'inspect', 'explain', 'status', 'info', 'download', 'export', 'browse', 'preview', 'resolve', 'validate', 'analyze', 'summarize', 'select', 'ls', 'cat', 'diff', 'compare', 'estimate', 'whoami', 'me', 'scan', 'ping', 'health', 'metadata', 'stats', 'logs', 'log', 'history', 'guide']);


const ALWAYS_VERBS = new Set(['create', 'update', 'delete', 'remove', 'write', 'edit', 'put', 'post', 'patch', 'set', 'add', 'insert', 'upsert', 'send', 'execute', 'exec', 'apply', 'drop', 'reset', 'truncate', 'move', 'rename', 'upload', 'approve', 'dismiss', 'rerun', 'cancel', 'trigger', 'dispatch', 'transfer', 'assign', 'destroy', 'wipe', 'purge', 'migrate', 'mkdir', 'copy', 'replace', 'or', 'and', 'publish', 'deploy', 'redeploy']);
const DB_SERVER_RE = /postgres|supabase|sql|mysql|maria|mongo|redis|prisma|neon|planetscale|firebase|firestore|dynamo|database|(^|[_-])db($|[_-])|turso|\bd1\b|bigquery|snowflake|clickhouse|cockroach|cassandra|elastic|pinecone|qdrant|weaviate|airtable/i;

const DEPLOY_SERVER_RE = /vercel|netlify|heroku|(^|[_-])fly($|[_-])|render|railway|aws|gcp|gcloud|azure|cloudflare|kubernetes|k8s|docker|terraform|deploy|pulumi|digitalocean|fastly|aptible|coolify/i;

const CODEHOST_SERVER_RE = /github|gitlab|bitbucket|gitea|codeberg|azure[_-]?devops/i;

const FILES_SERVER_RE = /filesystem|(^|[_-])fs($|[_-])|files?($|[_-])|desktop[_-]?commander|shell|terminal|editor|(^|[_-])ide($|[_-])|(^|[_-])git($|[_-])|code[_-]?runner|exec/i;

const CODEHOST_TOOL_RE = /pull_?request|(^|_)prs?($|_)|issue|release|workflow|gist|repositor|push_files|create_branch|delete_branch|commit|merge|fork|create_or_update_file/i;

const CLOUD_APP_RE = /claude_ai|google|drive|gmail|calendar|notion|slack|docs|sheets|slides|figma|linear|jira|confluence|asana|easel/i;

const FILES_TOOL_RE = /(write|edit|create|move|rename|delete|remove|patch|mkdir|append|replace)[_-]?(file|files|directory|dir|folder)|apply[_-]?(patch|diff|edit)|str[_-]?replace|run[_-]?(command|shell|script|code)|execute[_-]?(command|shell|script|code)|(^|[_-])(exec|shell|bash)($|[_-])/i;

function collectStrings(obj, out, depth) {
  out = out || [];
  depth = depth || 0;
  if (depth > 6 || out.length > 300) return out;
  if (typeof obj === 'string') out.push(obj);
  else if (Array.isArray(obj)) obj.forEach((x) => collectStrings(x, out, depth + 1));
  else if (obj && typeof obj === 'object') Object.values(obj).forEach((x) => collectStrings(x, out, depth + 1));
  return out;
}

function classifyMcp(toolName, input) {
  const m = /^mcp__(.+?)__(.+)$/.exec(toolName);
  const server = m ? m[1] : toolName;
  const tool = m ? m[2] : '';
  const words = tool
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[_\-.\s]+/)
    .filter(Boolean);
  const strings = collectStrings(input);
  const sqlText = strings.filter((s) => /\b(select|insert|update|delete|drop|create|alter|truncate|with|merge|grant)\b/i.test(s)).join(';\n');
  const sqlTool = words.some((w) => ['sql', 'query', 'execute', 'exec', 'run', 'statement'].includes(w));
  const cloud = CLOUD_APP_RE.test(server);
  let kind;
  if (CODEHOST_SERVER_RE.test(server) || (!cloud && CODEHOST_TOOL_RE.test(tool))) kind = 'codehost';
  else if (DB_SERVER_RE.test(server) || (!cloud && words.some((w) => ['sql', 'database', 'table', 'collection', 'migration', 'schema'].includes(w)))) kind = 'db';
  else if (DEPLOY_SERVER_RE.test(server) || (!cloud && words.some((w) => ['deploy', 'deployment', 'redeploy'].includes(w)))) kind = 'deploy';
  else if (cloud) kind = 'other';
  else kind = 'files'; // unknown servers (IDE, code tools...) may change code: treat them like file tools

  // After a read verb, words like merge/commit/run/review are usually nouns (get_commit, list_merge_requests);
  // only words that are always verbs turn the call into a write (get_or_create, list_and_delete).
  let read = READ_VERBS.has(words[0]) && !words.slice(1).some((w) => ALWAYS_VERBS.has(w));
  if (kind === 'db' && sqlTool && sqlText) read = sqlIsReadOnly(sqlText);
  if (kind === 'db' && read && sqlText && !sqlIsReadOnly(sqlText)) read = false;
  if (kind === 'files' && FILES_TOOL_RE.test(tool)) read = false;
  if (kind === 'codehost' && CODEHOST_TOOL_RE.test(tool) && !READ_VERBS.has(words[0])) read = false;

  let risky = null;
  if (!read) {
    const sqlWhy = kind === 'db' ? destructiveSql(sqlText) : null;
    if (sqlWhy) risky = sqlWhy;
    else if (words.some((w) => ['drop', 'truncate', 'wipe', 'purge', 'destroy'].includes(w))) risky = `${tool} deletes data permanently`;
    else if (words.includes('reset') && (kind === 'db' || kind === 'deploy')) risky = `${tool} resets data`;
    else if (words.some((w) => ['delete', 'remove'].includes(w)) && words.some((w) => ['database', 'db', 'project', 'branch', 'table', 'collection', 'bucket', 'instance', 'schema', 'repository', 'repo', 'app', 'service', 'site', 'deployment', 'volume', 'cluster'].includes(w))) {
      risky = `${tool} deletes something that can't be brought back`;
    }
  }
  return { server, tool, kind, read, risky };
}

module.exports = { collectStrings, classifyMcp };
