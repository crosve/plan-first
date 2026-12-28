'use strict';
/** Classifies deploy, publish, cloud and database-reset commands, and commands run inside containers. */


function infraReadLike(name, args) {
  const pos = args.filter((a) => !a.startsWith('-'));
  const p0 = pos[0] || '';
  const p1 = pos[1] || '';
  switch (name) {
    case 'docker':
    case 'podman':
      return (
        ['ps', 'images', 'logs', 'inspect', 'version', 'info', 'stats', 'top', 'port', 'history'].includes(p0) ||
        (p0 === 'compose' && ['ps', 'logs', 'config', 'ls', 'images', 'top', 'version'].includes(p1)) ||
        (['image', 'container', 'volume', 'network', 'context'].includes(p0) && ['ls', 'list', 'inspect', 'history', 'logs'].includes(p1))
      );
    case 'docker-compose':
      return ['ps', 'logs', 'config', 'images', 'top', 'version'].includes(p0);
    case 'kubectl':
    case 'oc':
      return (
        ['get', 'describe', 'logs', 'version', 'explain', 'api-resources', 'api-versions', 'top', 'cluster-info'].includes(p0) ||
        (p0 === 'config' && ['view', 'current-context', 'get-contexts', 'get-clusters'].includes(p1)) ||
        (p0 === 'auth' && p1 === 'can-i')
      );
    case 'terraform':
    case 'tofu':
      return (
        (p0 === 'plan' && !args.some((a) => /^-out(=|$)/.test(a))) ||
        ['validate', 'show', 'version', 'output', 'providers', 'graph'].includes(p0) ||
        (p0 === 'fmt' && args.includes('-check')) ||
        (p0 === 'state' && ['list', 'show'].includes(p1))
      );
    case 'helm':
      return ['list', 'ls', 'status', 'get', 'template', 'lint', 'version', 'history', 'show', 'search', 'env'].includes(p0) || (p0 === 'repo' && p1 === 'list');
    case 'aws':
    case 'gcloud':
    case 'az':
    case 'doctl': {
      const readish = pos.some((x) => /^(describe|list|get|show|ls|wait|help|version|whoami|info|status)(-|$)/.test(x));
      const writeish = pos.some((x) => /^(create|update|put|deploy|set|start|stop|run|invoke|cp|sync|mv|apply|attach|detach|modify|add|enable|disable|tag|untag|publish|push|import|restore|reboot|scale|delete|remove|rm|rb|terminate|destroy|purge|login|configure)(-|$)/.test(x));
      return readish && !writeish;
    }
    case 'heroku':
      return /^(logs|ps|apps|apps:info|releases|config|config:get|domains|addons|status|help|whoami)$/.test(p0);
    default:
      return false;
  }
}

/** `docker exec db psql ...`, `kubectl exec pod -- rm -rf /data`: the command inside the container. */
function containerInner(name, args) {
  const VAL = new Set(['-e', '--env', '-u', '--user', '-w', '--workdir', '--env-file', '--name', '-v', '--volume', '-p', '--publish', '--entrypoint', '--network', '--index', '--platform', '--mount', '-l', '--label', '-c', '--container', '-n', '--namespace']);
  const skip = (a, i) => {
    while (i < a.length && a[i].startsWith('-')) {
      if (VAL.has(a[i])) i++;
      i++;
    }
    return a.slice(i + 1);
  };
  if (['docker', 'podman'].includes(name)) {
    if (['exec', 'run'].includes(args[0])) return skip(args, 1);
    if (['compose', 'container'].includes(args[0]) && ['exec', 'run'].includes(args[1])) return skip(args, 2);
  }
  if (name === 'docker-compose' && ['exec', 'run'].includes(args[0])) return skip(args, 1);
  if (['kubectl', 'oc'].includes(name) && args[0] === 'exec') {
    const d = args.indexOf('--');
    return d >= 0 ? args.slice(d + 1) : [];
  }
  return null;
}

function dbResetReason(name, args) {
  const pos = args.filter((a) => !a.startsWith('-'));
  const low = args.map((a) => a.toLowerCase());
  switch (name) {
    case 'prisma':
      if (pos[0] === 'migrate' && pos[1] === 'reset') return 'prisma migrate reset wipes the database';
      if (pos[0] === 'db' && pos[1] === 'push' && (args.includes('--force-reset') || args.includes('--accept-data-loss'))) return 'prisma db push with --force-reset/--accept-data-loss deletes data';
      return null;
    case 'rails':
    case 'rake': {
      const t = pos.find((x) => /^db:(drop|reset|purge|schema:load|structure:load|migrate:reset|truncate_all|seed:replant)(:|$)/.test(x));
      return t ? `${name} ${t} deletes database data` : null;
    }
    case 'manage.py':
      return ['flush', 'reset_db'].includes(pos[0]) ? `manage.py ${pos[0]} deletes database data` : null;
    case 'python':
    case 'python3':
    case 'py': {
      const mi = args.indexOf('-m');
      if (mi >= 0 && args[mi + 1] === 'django' && ['flush', 'reset_db'].includes(args[mi + 2])) return `django ${args[mi + 2]} deletes database data`;
    }
    // falls through
    case 'python-manage':
      if (/(^|\/)manage\.py$/.test(pos[0] || '') && ['flush', 'reset_db'].includes(pos[1])) return `manage.py ${pos[1]} deletes database data`;
      return null;
    case 'django-admin':
      return ['flush', 'reset_db'].includes(pos[0]) ? `django-admin ${pos[0]} deletes database data` : null;
    case 'php':
      if (/(^|\/)artisan$/.test(pos[0] || '') && /^(migrate:fresh|migrate:reset|migrate:refresh|db:wipe)$/.test(pos[1] || '')) return `artisan ${pos[1]} wipes the database`;
      return null;
    case 'artisan':
      return /^(migrate:fresh|migrate:reset|migrate:refresh|db:wipe)$/.test(pos[0] || '') ? `artisan ${pos[0]} wipes the database` : null;
    case 'dropdb':
    case 'dropuser':
      return `${name} deletes a database`;
    case 'redis-cli':
      return low.includes('flushall') || low.includes('flushdb') ? 'redis FLUSHALL/FLUSHDB deletes every key' : null;
    case 'knex':
      return pos[0] === 'migrate:rollback' && args.includes('--all') ? 'knex migrate:rollback --all undoes every migration' : null;
    case 'sequelize':
    case 'sequelize-cli':
      return /^db:(drop|migrate:undo:all|seed:undo:all)$/.test(pos[0] || '') ? `sequelize ${pos[0]} deletes database data` : null;
    case 'typeorm':
      return pos[0] === 'schema:drop' ? 'typeorm schema:drop deletes every table' : null;
    case 'drizzle-kit':
      return pos[0] === 'drop' ? 'drizzle-kit drop deletes migrations' : null;
    case 'supabase':
      return pos[0] === 'db' && pos[1] === 'reset' ? 'supabase db reset wipes the database' : null;
    default:
      return null;
  }
}

/** Deploys, publishes and cloud changes. Returns {push, risky} or null. */
function infraLike(name, args) {
  const pos = args.filter((a) => !a.startsWith('-'));
  const p0 = pos[0] || '';
  const p1 = pos[1] || '';
  const P = { push: true };
  const R = (why) => ({ push: true, risky: why });
  switch (name) {
    case 'cdk':
      if (p0 === 'destroy') return R('cdk destroy deletes cloud infrastructure');
      return ['deploy', 'bootstrap', 'import', 'watch'].includes(p0) ? P : null;
    case 'sam':
      if (p0 === 'delete') return R('sam delete removes the deployed stack');
      return ['deploy', 'sync', 'publish'].includes(p0) ? P : null;
    case 'gsutil':
      if (p0 === 'rm' && args.some((a) => /^-[a-zA-Z]*r/i.test(a))) return R('gsutil rm -r deletes cloud files');
      if (['cp', 'rsync', 'mv'].includes(p0) && /^gs:\/\//.test(pos[pos.length - 1] || '')) return P;
      return ['rm', 'rb', 'acl', 'iam', 'setmeta'].includes(p0) ? P : null;
    case 'rsync':
    case 'scp': {
      const dest = pos[pos.length - 1] || '';
      return /^[^/]*:/.test(dest) && !/^[A-Za-z]:\\/.test(dest) ? P : null;
    }
    case 'dart':
    case 'flutter':
      return p0 === 'pub' && p1 === 'publish' ? P : null;
    case 'changeset':
      return p0 === 'publish' ? P : null;
    case 'semantic-release':
    case 'release-it':
    case 'np':
      return P;
    case 'eas':
      return ['submit', 'update'].includes(p0) || (p0 === 'build' && args.includes('--auto-submit')) ? P : null;
    case 'vsce':
    case 'ovsx':
    case 'jsr':
      return p0 === 'publish' ? P : null;
    case 'pod':
      return p0 === 'trunk' && p1 === 'push' ? P : null;
    case 'python':
    case 'python3':
    case 'py': {
      const mi = args.indexOf('-m');
      return mi >= 0 && args[mi + 1] === 'twine' && args[mi + 2] === 'upload' ? P : null;
    }
    case 'npm':
    case 'pnpm':
    case 'yarn':
    case 'bun':
      if (p0 === 'unpublish') return R('unpublishing removes a package other people may depend on');
      if (p0 === 'publish' || p0 === 'deprecate' || (p0 === 'dist-tag' && p1 !== 'ls') || (name === 'yarn' && p0 === 'npm' && p1 === 'publish')) return P;
      return null;
    case 'cargo':
      return ['publish', 'yank'].includes(p0) ? P : null;
    case 'gem':
      return ['push', 'yank'].includes(p0) ? P : null;
    case 'twine':
      return p0 === 'upload' ? P : null;
    case 'poetry':
    case 'flit':
    case 'hatch':
    case 'pdm':
    case 'uv':
      return p0 === 'publish' ? P : null;
    case 'docker':
    case 'podman':
      if (p0 === 'push' || (p0 === 'buildx' && args.includes('--push')) || (['compose', 'image', 'manifest'].includes(p0) && p1 === 'push')) return P;
      if (['system', 'volume', 'image', 'container', 'network', 'builder'].includes(p0) && ['prune', 'rm'].includes(p1)) return { risky: `docker ${p0} ${p1} deletes data` };
      if (p0 === 'compose' && p1 === 'down' && (args.includes('-v') || args.includes('--volumes'))) return { risky: 'docker compose down -v deletes the volumes (data)' };
      return null;
    case 'docker-compose':
      if (p0 === 'push') return P;
      return p0 === 'down' && (args.includes('-v') || args.includes('--volumes')) ? { risky: 'docker-compose down -v deletes the volumes (data)' } : null;
    case 'vercel':
    case 'vc':
      if (['remove', 'rm'].includes(p0)) return R('this removes a Vercel deployment');
      if (p0 === 'env' && ['add', 'rm', 'remove'].includes(p1)) return P;
      if (['ls', 'list', 'whoami', 'logs', 'inspect', 'help', 'login', 'logout', 'link', 'pull', 'dev', 'build', 'env'].includes(p0) || args.includes('--version')) return null;
      return P;
    case 'netlify':
      if (p0 === 'deploy') return P;
      return /delete/.test(p0) ? R('this deletes a Netlify site') : null;
    case 'fly':
    case 'flyctl':
      if (p0 === 'destroy' || (p0 === 'apps' && p1 === 'destroy') || (p0 === 'volumes' && ['destroy', 'delete'].includes(p1))) return R('this destroys a Fly app or volume');
      return ['deploy', 'launch', 'scale'].includes(p0) || (p0 === 'secrets' && p1 === 'set') ? P : null;
    case 'heroku':
      if (/destroy|pg:reset|pg:kill/.test(p0)) return R(`heroku ${p0} deletes data`);
      if (/^(logs|ps|apps|apps:info|releases|config|config:get|domains|addons|status|help|whoami|login)$/.test(p0) || args.includes('--version')) return null;
      return P;
    case 'firebase':
      if (/delete/.test(p0)) return R(`firebase ${p0} deletes data`);
      return ['deploy', 'hosting:channel:deploy'].includes(p0) ? P : null;
    case 'wrangler':
      if (p0 === 'delete' || p1 === 'delete') return R(`wrangler ${p0} ${p1} deletes it`);
      return ['deploy', 'publish'].includes(p0) || (p0 === 'pages' && p1 === 'deploy') || (p0 === 'secret' && p1 === 'put') ? P : null;
    case 'serverless':
    case 'sls':
      if (p0 === 'remove') return R('serverless remove deletes the deployed service');
      return p0 === 'deploy' ? P : null;
    case 'terraform':
    case 'tofu':
    case 'terragrunt':
      if (p0 === 'destroy' || (p0 === 'apply' && args.includes('-destroy'))) return R('terraform destroy deletes infrastructure');
      return ['apply', 'import', 'taint'].includes(p0) || (p0 === 'state' && ['rm', 'mv', 'push'].includes(p1)) ? P : null;
    case 'pulumi':
      if (p0 === 'destroy') return R('pulumi destroy deletes infrastructure');
      return ['up', 'update', 'refresh', 'import'].includes(p0) ? P : null;
    case 'kubectl':
    case 'oc':
      if (['delete', 'drain'].includes(p0)) return R(`kubectl ${p0} removes running services`);
      return ['apply', 'create', 'replace', 'patch', 'scale', 'rollout', 'set', 'edit', 'annotate', 'label', 'expose', 'run', 'autoscale', 'cordon', 'taint'].includes(p0) ? P : null;
    case 'helm':
      if (['uninstall', 'delete', 'del'].includes(p0)) return R('helm uninstall removes a running release');
      return ['install', 'upgrade', 'rollback', 'push'].includes(p0) ? P : null;
    case 'aws':
    case 'gcloud':
    case 'az':
    case 'doctl': {
      const joined = ' ' + pos.join(' ') + ' ';
      const isS3SingleRm = name === 'aws' && p0 === 's3' && p1 === 'rm' && !args.includes('--recursive');
      if (!isS3SingleRm && / (delete|rb|destroy|remove|terminate|purge|rm)( |-)| delete-/.test(joined)) return R(`${name} ${p0} ${p1} deletes cloud resources`);
      const readish = pos.some((x) => /^(describe|list|get|show|ls|wait|help|version|whoami|login|configure|info|status)(-|$)/.test(x));
      const writeish = pos.some((x) => /^(create|update|put|deploy|set|start|stop|run|invoke|cp|sync|mv|apply|attach|detach|modify|add|enable|disable|tag|untag|publish|push|import|restore|reboot|scale)(-|$)/.test(x));
      if ((readish && !writeish) || pos.length <= 1) return null;
      return P;
    }
    case 'supabase':
      return (p0 === 'db' && p1 === 'push') || (p0 === 'functions' && p1 === 'deploy') || (p0 === 'secrets' && p1 === 'set') ? P : null;
    case 'railway':
      if (['down', 'delete'].includes(p0)) return R(`railway ${p0} removes a deployment`);
      return ['up', 'deploy'].includes(p0) ? P : null;
    case 'render':
      return /deploy/.test(p0) ? P : null;
    case 'eb':
      if (p0 === 'terminate') return R('eb terminate deletes the environment');
      return p0 === 'deploy' ? P : null;
    case 'mvn':
    case 'mvnw':
      return pos.includes('deploy') ? P : null;
    case 'gradle':
    case 'gradlew':
      return pos.some((t) => /^publish/.test(t)) ? P : null;
    case 'dotnet':
      return p0 === 'nuget' && p1 === 'push' ? P : null;
    case 'deno':
      return ['publish', 'deploy'].includes(p0) ? P : null;
    case 'glab':
    case 'hub':
    case 'tea':
      if (['view', 'list', 'ls', 'status', 'diff', 'checks'].includes(p1) || ['--version', 'help'].includes(p0) || (p0 === 'auth' && p1 === 'status')) return null;
      return P;
    default:
      return null;
  }
}

module.exports = {
  infraReadLike,
  containerInner,
  dbResetReason,
  infraLike,
};
