'use strict';
/** Classifies gh, claude and HTTP clients (curl, httpie...). */


function classifyGh(argsIn) {
  const args = [];
  for (let i = 0; i < argsIn.length; i++) {
    const x = argsIn[i];
    if (['-R', '--repo', '--hostname'].includes(x)) {
      i++;
      continue;
    }
    if (/^(-R.|--repo=|--hostname=)/.test(x)) continue;
    args.push(x);
  }
  const pos = args.filter((a) => !a.startsWith('-'));
  const a0 = pos[0] || '';
  const a1 = pos[1] || '';
  if (/\$|`/.test(a0) || /\$|`/.test(a1)) return { cat: 'push', push: true };
  if (args.length === 0 || ['--version', '--help', 'help', 'version', 'status', 'browse', 'search', 'completion'].includes(a0 || args[0])) return { cat: 'read' };
  if (a0 === 'api') return ghApiIsRead(args.slice(args.indexOf('api') + 1)) ? { cat: 'read' } : { cat: 'push', push: true };
  const READ = {
    pr: ['view', 'list', 'status', 'diff', 'checks'],
    issue: ['view', 'list', 'status'],
    repo: ['view', 'list'],
    release: ['view', 'list'],
    run: ['view', 'list', 'watch'],
    workflow: ['view', 'list'],
    label: ['list'],
    gist: ['view', 'list'],
    secret: ['list'],
    variable: ['list', 'get'],
    cache: ['list'],
    ruleset: ['list', 'view', 'check'],
    codespace: ['list'],
    org: ['list'],
    project: ['list', 'view', 'field-list', 'item-list'],
    auth: ['status'],
    config: ['get', 'list'],
    extension: ['list'],
    alias: ['list'],
    'ssh-key': ['list'],
    'gpg-key': ['list'],
  };
  if (READ[a0] && READ[a0].includes(a1)) return { cat: 'read' };
  const LOCAL = {
    pr: ['checkout'],
    repo: ['clone'],
    auth: ['login', 'logout', 'setup-git', 'refresh', 'switch'],
    run: ['download'],
    release: ['download'],
    gist: ['clone'],
    extension: ['install', 'upgrade', 'remove'],
    alias: ['set', 'delete'],
    config: ['set'],
  };
  if (LOCAL[a0] && LOCAL[a0].includes(a1)) return { cat: 'build' };
  if (['repo', 'release'].includes(a0) && a1 === 'delete') {
    return { cat: 'push', push: true, risky: `gh ${a0} delete permanently deletes it on GitHub` };
  }
  return { cat: 'push', push: true };
}

function ghApiIsRead(rest) {
  let method = null;
  let hasFields = false;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '-X' || a === '--method') method = String(rest[i + 1] || '').toUpperCase();
    else if (a.startsWith('--method=')) method = a.slice(9).toUpperCase();
    else if (/^-X./.test(a)) method = a.slice(2).toUpperCase();
    else if (['-f', '-F', '--field', '--raw-field', '--input'].includes(a) || /^--(raw-)?field=/.test(a) || a.startsWith('--input=') || /^-[fF]./.test(a)) hasFields = true;
  }
  if (method) return method === 'GET' || method === 'HEAD';
  return !hasFields;
}

function classifyClaudeCli(args) {
  const [a0 = '', a1 = '', a2 = ''] = args;
  if (['--version', '-v', '--help', '-h'].includes(a0)) return { cat: 'read' };
  if (['plugin', 'plugins'].includes(a0) && ['list', 'validate', 'details', 'help', '--help'].includes(a1)) return { cat: 'read' };
  if (['plugin', 'plugins'].includes(a0) && a1 === 'marketplace' && a2 === 'list') return { cat: 'read' };
  if (a0 === 'mcp' && ['list', 'get'].includes(a1)) return { cat: 'read' };
  if (['plugin', 'plugins', 'config', 'mcp', 'settings', 'permissions', 'hooks', 'update', 'install', 'uninstall'].includes(a0)) {
    return { cat: 'build', protectedCli: true };
  }
  return { cat: 'build' };
}

function hasWriteMethod(name, args) {
  if (args.some((a) => /^(-K|--config)(=|$)/.test(a) || /^-[a-zA-Z]*K$/.test(a))) return true; // method hidden in a config file
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if ((a === '-X' || a === '--request' || a === '--method') && !/^(GET|HEAD)$/i.test(args[i + 1] || '')) return true;
    if (/^--(request|method)=/.test(a) && !/=(GET|HEAD)$/i.test(a)) return true;
    if (/^-X./.test(a) && !/^-X(GET|HEAD)$/i.test(a)) return true;
    if (/^--(data|data-raw|data-binary|data-urlencode|json|form|upload-file|post-data|post-file|body-data|body-file)/.test(a)) return true;
    if (['-d', '-F', '-T'].includes(a) || /^-[dFT]./.test(a)) return true;
  }
  if (['http', 'https', 'xh', 'xhs'].includes(name)) {
    const pos = args.filter((a) => !a.startsWith('-'));
    if (pos[0] && /^[A-Za-z]+$/.test(pos[0]) && /^(post|put|patch|delete)$/i.test(pos[0])) return true;
    if (pos.slice(1).some((p) => /^[^=:@\s]+(:=@?|=@?|@)/.test(p) && !/^[^=]+==/.test(p))) return true; // httpie data items
    if (args.some((a) => a === '-f' || a === '--form')) return true;
  }
  return false;
}

function curlLocalRead(name, args) {
  if (!['curl', 'http', 'https', 'xh'].includes(name)) return false;
  const OUT = /^(-o|--output|-O|--remote-name|-K|--config|-D|--dump-header|-c|--cookie-jar|--trace|--libcurl|--etag-save|--hsts|--alt-svc|--output-dir|--create-dirs|-T|--upload-file|--download|-d|--data|--unix-socket)/;
  if (args.some((a) => OUT.test(a) || (/^-[a-zA-Z]*[oOKDcT]/.test(a) && !a.startsWith('--')))) return false;
  const urls = args.filter((a) => !a.startsWith('-'));
  return urls.length > 0 && urls.every((u) => /^(https?:\/\/)?(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?(\/\S*)?$/i.test(u));
}

module.exports = {
  classifyGh,
  classifyClaudeCli,
  hasWriteMethod,
  curlLocalRead,
  ghApiIsRead,
};
