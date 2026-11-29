import { CloudflareApi, desiredCors, R2_BUCKETS, sameCors } from './bootstrap.mjs';

const validOrigins = ['https://mezfit.online', 'https://mezfit.ru'];
const mediaBucket = '/r2/buckets/' + R2_BUCKETS[1];
const publicKeyName = 'MEZFIT_MEDIA_DELEGATION_PUBLIC_KEY';

function hasAll(values, requested) {
  return Array.isArray(values) && requested.every(value => values.some(item =>
    typeof item === 'string' && item.toLowerCase() === value.toLowerCase()));
}

function covers(rules, origin, wanted) {
  return wanted.allowed.methods.every(method => {
    const required = method === 'PUT' ? ['Content-Type', 'If-None-Match'] : ['Range'];
    const matching = rules.find(rule => hasAll(rule.allowed?.origins, [origin])
      && hasAll(rule.allowed?.methods, [method])
      && (hasAll(rule.allowed?.headers, required) || hasAll(rule.allowed?.headers, ['*'])));
    return hasAll(matching?.exposeHeaders, wanted.exposeHeaders);
  });
}

async function checkWorker(api, expected, installed) {
  const { result } = await api.request(api.path('/workers/scripts/mezfit/settings'));
  const bindings = result?.bindings;
  if (!Array.isArray(bindings)
    || !bindings.some(item => item?.name === 'R2_BINDING_DISCUSSION_MEDIA' && item.type === 'r2_bucket'
      && item.bucket_name === R2_BUCKETS[1])) {
    throw new Error('Workers settings do not contain the expected private discussion bucket binding.');
  }
  const existing = bindings.filter(item => item.name === publicKeyName);
  if (existing.length > 1
    || (existing.length === 1 && (existing[0].type !== 'plain_text' || existing[0].text !== expected))
    || (installed && (!expected || !existing.length))) {
    throw new Error('Workers settings have a missing or conflicting discussion-media delegation public key.');
  }
}

async function checkPrivacy(api) {
  const [bucket, managed, custom] = await Promise.all([
    api.request(api.path(mediaBucket)),
    api.request(api.path(mediaBucket + '/domains/managed')),
    api.request(api.path(mediaBucket + '/domains/custom')),
  ]);
  if (bucket.result?.name !== R2_BUCKETS[1] || managed.result?.enabled !== false
    || !Array.isArray(custom.result?.domains) || custom.result.domains.some(domain => domain.enabled !== false)) {
    throw new Error('Discussion R2 bucket is missing or has unexpected public domain access.');
  }
}

async function readCors(api) {
  const reply = await api.request(api.path(mediaBucket + '/cors'), { optional404: true });
  const cors = reply === null ? { rules: [] } : reply.result;
  if (!Array.isArray(cors?.rules) || cors.rules.some(rule => !rule?.allowed
    || !Array.isArray(rule.allowed.origins) || !Array.isArray(rule.allowed.methods))) {
    throw new Error('Unexpected discussion R2 CORS document.');
  }
  return cors;
}

async function configureCors(api, origins) {
  const route = api.path(mediaBucket + '/cors');
  const before = await readCors(api);
  const wanted = desiredCors(origins[0]).rules[0];
  if (origins.every(origin => covers(before.rules, origin, wanted))) return;
  wanted.id = 'mezfit-browser-discussion-media';
  wanted.allowed.origins = origins;
  if (before.rules.some(rule => rule.id === wanted.id)) {
    throw new Error('Existing managed R2 browser media CORS rule conflicts with the required rules.');
  }
  const desired = { rules: [wanted, ...before.rules] };
  if (JSON.stringify(await readCors(api)) !== JSON.stringify(before)) {
    throw new Error('Discussion R2 CORS changed while preparing the update.');
  }
  await api.request(route, { method: 'PUT', body: desired });
  const after = await readCors(api);
  if (!sameCors(after, desired) || after.rules[0]?.id !== wanted.id
    || !origins.every(origin => covers(after.rules, origin, wanted))) {
    throw new Error('Discussion R2 CORS failed readback.');
  }
}

async function main() {
  const api = new CloudflareApi(process.env.CLOUDFLARE_ACCOUNT_ID, process.env.CLOUDFLARE_API_TOKEN);
  const bucketApi = new CloudflareApi(process.env.CLOUDFLARE_ACCOUNT_ID,
    process.env.CLOUDFLARE_BOOTSTRAP_API_TOKEN || process.env.CLOUDFLARE_API_TOKEN);
  const mode = process.argv[2];
  const origins = (process.env.BROWSER_MEDIA_ORIGINS ?? '').split(',');
  if (!['prepare', 'verify'].includes(mode) || !origins.includes(validOrigins[0])
    || !origins.every(origin => validOrigins.includes(origin))) throw new Error('Invalid browser media rollout configuration.');
  const expected = process.env[publicKeyName] ?? '';
  await Promise.all([checkWorker(api, expected, mode === 'verify'), checkPrivacy(bucketApi)]);
  if (mode === 'prepare') {
    if (process.env.GITHUB_REPOSITORY !== 'buropotok/mezfit' || process.env.GITHUB_REF !== 'refs/heads/main'
      || process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || process.env.GITHUB_ACTOR !== 'buropotok'
      || process.env.GITHUB_TRIGGERING_ACTOR !== 'buropotok' || process.env.CONFIRMATION !== 'ACTIVATE_BROWSER_DISCUSSION_MEDIA') {
      throw new Error('Explicit repository owner confirmation on main is required to configure R2 CORS.');
    }
    await configureCors(bucketApi, origins);
  }
  console.log('Verified Worker discussion bucket binding, key settings, and private R2 domains.');
}

main().catch(error => {
  console.error(error instanceof TypeError ? 'Cloudflare browser media API unavailable or invalid.' : error.message);
  process.exitCode = 1;
});
