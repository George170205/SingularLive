const { createPublicKey, verify } = require('node:crypto');

function googleIdentity(audience, subjects, fetchFn = fetch) {
  let keys;
  let expires = 0;
  let loading;

  async function getKeys() {
    if (Date.now() < expires) return keys;
    loading ??= (async () => {
      const response = await fetchFn('https://www.googleapis.com/oauth2/v3/certs', {
        signal: AbortSignal.timeout(5000),
        redirect: 'error'
      });
      if (!response.ok) throw new Error('JWKS');
      const { keys: verifiedKeys } = await response.json();
      const maxAge = /max-age=(\d+)/.exec(response.headers.get('cache-control') || '');
      keys = verifiedKeys;
      expires = Date.now() + 1000 * Math.min(Number(maxAge?.[1] ?? 60), 3600);
      return keys;
    })().finally(() => { loading = undefined; });
    return loading;
  }

  return async authorization => {
    const match = /^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(authorization || '');
    if (!match || match[0].length > 8192) return null;
    try {
      const [, header, claims, signature] = match;
      const decode = part => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
      const { alg, kid } = decode(header);
      const identity = decode(claims);
      if (alg !== 'RS256' || typeof kid !== 'string' ||
          !['https://accounts.google.com', 'accounts.google.com'].includes(identity.iss) ||
          identity.aud !== audience || !Number.isSafeInteger(identity.exp) ||
          identity.exp <= Date.now() / 1000 || !subjects.has(identity.sub)) return null;
      const jwk = (await getKeys()).find(key => key.kid === kid && key.kty === 'RSA' && key.alg === 'RS256');
      if (!jwk) return null;
      const valid = verify('RSA-SHA256', Buffer.from(header + '.' + claims),
        createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(signature, 'base64url'));
      return valid ? identity.sub : null;
    } catch {
      return null;
    }
  };
}
module.exports = { googleIdentity };
