import type {
  Claims,
  JsonWebKeySet,
  Metadata,
  OAuthClientIdMetadataDocument,
} from './rfc.ts';

function decodePart(part: string) {
  return JSON.parse(new TextDecoder().decode(decodeBytes(part)));
}

function decodeBytes(part: string): Uint8Array {
  const base64 = part.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(
    atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')),
    (c) => c.charCodeAt(0),
  );
}

/**
 * Verify a JWT signature (ES256 or RS256) against a JSON Web Key Set
 * and return its claims. Does NOT validate claims - callers must check
 * issuer, audience, expiry, etc. for their own use case.
 */
export async function verifyJwtSignature(
  token: string,
  jwks: JsonWebKeySet,
): Promise<Claims> {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed JWT');
  }

  const [encodedHeader, encodedPayload, encodedSignature] = parts;
  const header = decodePart(encodedHeader);
  const claims: Claims = decodePart(encodedPayload);

  // ES256 (EC P-256) or RS256 (RSA)
  const alg = header.alg;
  if (!['ES256', 'RS256'].includes(alg) || !header.kid) {
    throw new Error('Unexpected signing algorithm or missing kid');
  }

  const jwk = jwks.keys.find(
    (key) =>
      key.kid === header.kid &&
      ((alg === 'ES256' &&
        key.kty === 'EC' &&
        key.crv === 'P-256') ||
        (alg === 'RS256' && key.kty === 'RSA')) &&
      (!key.use || key.use === 'sig') &&
      (!key.alg || key.alg === alg),
  );

  if (!jwk) throw new Error('Signing key not found');

  const publicKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    alg === 'ES256'
      ? { name: 'ECDSA', namedCurve: 'P-256' }
      : { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify'],
  );

  const valid = await crypto.subtle.verify(
    alg === 'ES256'
      ? { name: 'ECDSA', hash: 'SHA-256' }
      : { name: 'RSASSA-PKCS1-v1_5' },
    publicKey,
    decodeBytes(encodedSignature),
    new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`),
  );

  if (!valid) throw new Error('Invalid JWT signature');

  return claims;
}

/**
 * Validate an OIDC ID token: verify its signature against the issuer's
 * JWKS, then check issuer, audience, authorized party, nonce and time
 * claims. Returns the verified claims.
 */
export async function validateIdToken(
  token: string,
  nonce: string,
  config: OAuthClientIdMetadataDocument,
  metadata: Metadata,
  jwks: JsonWebKeySet,
): Promise<Claims> {
  if (typeof token !== 'string') {
    throw new Error('Missing ID token');
  }

  // Verify the signature, then validate the claims below.
  const claims = await verifyJwtSignature(token, jwks);

  const now = Math.floor(Date.now() / 1000);

  if (claims.iss !== metadata.issuer) {
    throw new Error('Invalid issuer');
  }

  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];

  if (!audience.includes(config.client_id)) {
    throw new Error('Invalid audience');
  }

  if (audience.length > 1 && claims.azp !== config.client_id) {
    throw new Error('Invalid authorized party');
  }

  if (claims.nonce !== nonce) {
    throw new Error('Invalid nonce');
  }

  if (!Number.isFinite(claims.exp) || claims.exp <= now) {
    throw new Error('ID token expired');
  }

  if (
    !Number.isFinite(claims.iat) ||
    claims.iat > now + 60
  ) {
    throw new Error('Invalid issued-at time');
  }

  if (
    claims.nbf !== undefined &&
    (!Number.isFinite(claims.nbf) || claims.nbf > now + 60)
  ) {
    throw new Error('ID token not yet valid');
  }

  return claims;
}
