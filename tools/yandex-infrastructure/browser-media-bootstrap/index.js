// Private Cloud Function. The ECDSA private key is created in Yandex Cloud
// and is sent once to the Yandex Lockbox API. The response carries no key.
const { generateKeyPairSync } = require('node:crypto');

const endpoint = 'https://lockbox.api.cloud.yandex.net/lockbox/v1/secrets';
const name = 'mezfit-browser-discussion-media';

function response(statusCode, status) {
  return { statusCode, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: JSON.stringify({ status }) };
}

exports.handler = async function (event, context) {
  if (event.httpMethod !== 'POST' || event.body || !/^[a-z0-9]{20}$/.test(process.env.YC_FOLDER_ID ?? '')) {
    return response(400, 'INVALID_BOOTSTRAP_INVOCATION');
  }
  const token = context?.token?.access_token;
  if (typeof token !== 'string' || !token) return response(502, 'RUNTIME_IAM_TOKEN_MISSING');
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  let stage = 'LOCKBOX_LIST';
  try {
    const query = new URLSearchParams({ folderId: process.env.YC_FOLDER_ID, pageSize: '1000' });
    for (let page = 0; ; page++) {
      if (page === 10) return response(502, stage + '_PAGINATION_LIMIT');
      const listing = await fetch(endpoint + '?' + query, { headers, redirect: 'error', signal: AbortSignal.timeout(4000) });
      if (!listing.ok) return response(502, stage + '_HTTP_' + listing.status);
      const { secrets = [], nextPageToken } = await listing.json();
      if (!Array.isArray(secrets)) return response(502, stage + '_INVALID');
      if (secrets.some(secret => secret.name === name)) return response(200, 'EXISTS');
      if (!nextPageToken) break;
      query.set('pageToken', nextPageToken);
    }

    stage = 'LOCKBOX_CREATE';
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const created = await fetch(endpoint, {
      method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(8000),
      body: JSON.stringify({
        name, folderId: process.env.YC_FOLDER_ID, deletionProtection: true,
        description: 'Mezfit managed browser discussion media',
        createVersion: true,
        versionDescription: 'spki:' + publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'),
        versionPayloadEntries: [{ key: 'private_key',
          textValue: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url') }],
      }),
    });
    if (!created.ok) return response(502, stage + '_HTTP_' + created.status);
    stage = 'LOCKBOX_OPERATION';
    const { id } = await created.json();
    if (typeof id !== 'string' || !/^[a-z0-9]+$/.test(id)) return response(502, stage + '_INVALID');
    return response(200, id);
  } catch {
    return response(502, stage + '_UNAVAILABLE');
  }
};
