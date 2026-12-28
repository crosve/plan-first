'use strict';
/** Unit tests for scripts/lib/shell/infra.js (deploys, publishing, cloud, containers, database resets) */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { lib } = require('../../helpers');

const { infraLike, infraReadLike, containerInner, dbResetReason } = lib('shell/infra');
const call = (fn, s) => {
  const [name, ...args] = s.split(' ').filter(Boolean);
  return fn(name, args);
};

describe('shell/infra.js', () => {
  const outward = [
    'npm publish', 'yarn npm publish', 'npm deprecate x', 'cargo publish', 'gem push x.gem', 'twine upload dist/*', 'poetry publish',
    'docker push img', 'docker buildx build --push .', 'docker compose push', 'docker image push x', 'docker-compose push',
    'vercel', 'vercel --prod', 'vercel deploy', 'vercel env add X', 'netlify deploy', 'fly deploy', 'flyctl secrets set X=1', 'heroku config:set X=1',
    'firebase deploy', 'wrangler deploy', 'wrangler pages deploy', 'serverless deploy', 'terraform apply', 'terraform state rm x', 'pulumi up',
    'kubectl apply -f x', 'kubectl scale x', 'helm install x', 'helm push x', 'aws s3 cp a s3://b', 'aws lambda update-function-code', 'gcloud run deploy',
    'supabase db push', 'supabase functions deploy x', 'railway up', 'render deploy', 'eb deploy', 'mvn deploy', 'gradle publish', 'dotnet nuget push x',
    'glab mr create', 'cdk deploy', 'sam deploy', 'gsutil cp x gs://b/x', 'gsutil acl set x', 'rsync -a out/ user@host:/srv', 'scp f host:/tmp',
    'dart pub publish', 'changeset publish', 'semantic-release', 'release-it', 'np', 'eas submit', 'eas build --auto-submit', 'vsce publish',
    'jsr publish', 'pod trunk push x', 'python -m twine upload dist/x', 'deno publish',
  ];
  for (const c of outward) test(`outward: ${c}`, () => assert.equal(call(infraLike, c)?.push, true, c));

  const destructive = [
    'npm unpublish x', 'vercel rm x', 'netlify sites:delete', 'fly destroy x', 'fly volumes destroy v', 'heroku apps:destroy', 'heroku pg:reset',
    'firebase firestore:delete x', 'wrangler delete', 'serverless remove', 'terraform destroy', 'terraform apply -destroy', 'pulumi destroy',
    'kubectl delete pod x', 'kubectl drain n', 'helm uninstall x', 'aws s3 rm s3://b --recursive', 'aws s3 rb s3://b', 'aws ec2 terminate-instances x',
    'gcloud sql instances delete x', 'railway down', 'eb terminate', 'cdk destroy', 'sam delete', 'gsutil rm -r gs://b',
    'docker system prune', 'docker volume rm v', 'docker compose down -v', 'docker-compose down --volumes',
  ];
  for (const c of destructive) test(`destructive: ${c}`, () => assert.ok(call(infraLike, c)?.risky, c));

  test('not infrastructure actions', () => {
    for (const c of ['npm test', 'docker build .', 'docker compose up', 'vercel ls', 'vercel env ls', 'heroku logs', 'kubectl get pods', 'helm list', 'terraform plan', 'aws', 'rsync -a a/ b/', 'scp a b', 'gsutil ls', 'eas build', 'unknown x']) {
      assert.equal(call(infraLike, c)?.push ?? null, null, c);
    }
  });

  test('deleting one cloud file is an outward change, not a destructive one', () => {
    const r = call(infraLike, 'aws s3 rm s3://b/one-file');
    assert.equal(r.push, true);
    assert.equal(r.risky, undefined);
  });

  test('read-only cloud and container queries', () => {
    for (const c of ['docker ps', 'docker compose ps', 'docker image ls', 'docker-compose logs', 'kubectl get pods', 'kubectl config view', 'kubectl auth can-i get x', 'terraform plan', 'terraform validate', 'terraform fmt -check', 'terraform state list', 'helm list', 'helm repo list', 'aws s3 ls', 'aws ec2 describe-instances', 'heroku logs']) {
      assert.ok(call(infraReadLike, c), c);
    }
    for (const c of ['docker run x', 'kubectl apply -f x', 'kubectl config use-context x', 'terraform plan -out=p', 'terraform apply', 'aws s3 cp a b', 'aws configure list', 'helm install x', 'heroku config:set X', 'git status']) {
      assert.ok(!call(infraReadLike, c), c);
    }
  });

  test('commands run inside containers are extracted', () => {
    assert.deepEqual(call(containerInner, 'docker exec -it -u root db psql -c x'), ['psql', '-c', 'x']);
    assert.deepEqual(call(containerInner, 'docker compose exec -T db rm -rf /data'), ['rm', '-rf', '/data']);
    assert.deepEqual(call(containerInner, 'docker-compose run --rm web npm test'), ['npm', 'test']);
    assert.deepEqual(call(containerInner, 'kubectl exec pod -- ls'), ['ls']);
    assert.deepEqual(call(containerInner, 'kubectl exec pod'), []);
    assert.equal(call(containerInner, 'docker ps'), null);
  });

  test('database resets', () => {
    for (const c of ['prisma migrate reset', 'prisma db push --accept-data-loss', 'rails db:drop', 'rake db:reset', 'rails db:schema:load', 'python manage.py flush', 'python -m django flush', 'manage.py reset_db', 'django-admin flush', 'php artisan migrate:fresh', 'artisan db:wipe', 'dropdb app', 'redis-cli FLUSHALL', 'knex migrate:rollback --all', 'sequelize db:drop', 'typeorm schema:drop', 'drizzle-kit drop', 'supabase db reset']) {
      assert.ok(call(dbResetReason, c), c);
    }
    for (const c of ['prisma migrate dev', 'prisma db push', 'rails db:migrate', 'python manage.py migrate', 'php artisan migrate', 'redis-cli get x', 'knex migrate:rollback', 'supabase start', 'psql']) {
      assert.equal(call(dbResetReason, c), null, c);
    }
  });
});
