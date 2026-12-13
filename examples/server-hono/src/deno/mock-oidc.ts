import * as process from 'node:process';

import type { Hono } from 'hono';

interface AuthorizationCodeEntry {
  clientId: string;
  redirectUri: string;
  scope: string;
  codeChallenge?: string;
  nonce?: string;
}

// In-memory stores, sufficient for testing. Codes and tokens are single-use.
const authorizationCodes = new Map<string, AuthorizationCodeEntry>();
const accessTokens = new Map<string, AuthorizationCodeEntry>();

const TOKEN_LIFETIME_SECONDS = 3600;

function randomToken(): string {
  return crypto.randomUUID() + crypto.randomUUID();
}

function b64url(bytes: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function sha256(value: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(value),
  );
}

// ES256 signing key for the mock ID tokens, generated once per server start.
const signingKey = await crypto.subtle.generateKey(
  { name: 'ECDSA', namedCurve: 'P-256' },
  true,
  ['sign', 'verify'],
);

const signingKid = 'mock-oidc-key-1';

async function getPublicJwk(): Promise<Record<string, unknown>> {
  const jwk = await crypto.subtle.exportKey('jwk', signingKey.publicKey);
  return {
    ...jwk,
    kid: signingKid,
    alg: 'ES256',
    use: 'sig',
  };
}

async function signIdToken(
  issuer: string,
  clientId: string,
  nonce: string | undefined,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'ES256', typ: 'JWT', kid: signingKid };
  const payload = {
    iss: issuer,
    sub: 'mock-user',
    aud: clientId,
    azp: clientId,
    nonce,
    iat: now,
    nbf: now,
    exp: now + TOKEN_LIFETIME_SECONDS,
  };

  const encodedHeader = b64url(
    new TextEncoder().encode(JSON.stringify(header)).buffer as ArrayBuffer,
  );
  const encodedPayload = b64url(
    new TextEncoder().encode(JSON.stringify(payload)).buffer as ArrayBuffer,
  );

  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    signingKey.privateKey,
    new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`),
  );

  return `${encodedHeader}.${encodedPayload}.${b64url(signature)}`;
}

function getClientCredentials(): { clientId: string; clientSecret: string } {
  return {
    clientId: process.env.OIDC_CLIENT_ID ?? 'kerebron-e2e',
    clientSecret: process.env.OIDC_CLIENT_SECRET ?? 'kerebron-e2e-secret',
  };
}

export function install(
  { app }: { app: Hono },
) {
  app.get('/mock-oidc/.well-known/openid-configuration', (c) => {
    const serverUrl = new URL(c.req.url);
    serverUrl.pathname = '/mock-oidc';

    return c.json({
      'issuer': serverUrl.href,
      'jwks_uri': serverUrl.href + '/.well-known/jwks',
      'subject_types_supported': ['public'],
      'response_types_supported': ['code'],
      'claims_supported': ['sub', 'aud', 'exp', 'nbf', 'iat', 'iss', 'nonce'],
      'id_token_signing_alg_values_supported': ['ES256'],
      // 'scopes_supported': ['openid', 'offline_access'],
      'authorization_endpoint': serverUrl.href + '/oauth/authorize',
      'token_endpoint': serverUrl.href + '/oauth/access_token',
      'response_modes_supported': ['query'],
      'grant_types_supported': [
        'authorization_code',
        'refresh_token',
        'urn:ietf:params:oauth:grant-type:device_code',
      ],
      'code_challenge_methods_supported': ['S256'],
    });
  });

  app.get('/mock-oidc/.well-known/jwks', (c) => {
    return getPublicJwk().then((jwk) => c.json({ keys: [jwk] }));
  });

  app.get('/mock-oidc/oauth/authorize', (c) => {
    const responseMode = c.req.query('response_mode');
    if (responseMode && responseMode !== 'query') {
      return c.json({ error: 'unsupported_response_mode' }, 400);
    }

    const responseType = c.req.query('response_type');
    if (responseType !== 'code') {
      return c.json({ error: 'unsupported_response_type' }, 400);
    }

    const clientId = c.req.query('client_id');
    const redirectUri = c.req.query('redirect_uri');
    if (!clientId || !redirectUri) {
      return c.json({ error: 'invalid_request' }, 400);
    }

    const scope = c.req.query('scope') ?? 'openid';
    const state = c.req.query('state') ?? '';
    const nonce = c.req.query('nonce') || undefined;
    const codeChallenge = c.req.query('code_challenge') || undefined;
    const codeChallengeMethod = c.req.query('code_challenge_method');

    if (codeChallenge && codeChallengeMethod !== 'S256') {
      return c.json({ error: 'invalid_request' }, 400);
    }

    const code = randomToken();
    authorizationCodes.set(code, {
      clientId,
      redirectUri,
      scope,
      codeChallenge,
      nonce,
    });

    const redirectUrl = new URL(redirectUri);
    redirectUrl.searchParams.set('code', code);
    if (state) {
      redirectUrl.searchParams.set('state', state);
    }

    return c.html(
      `<html lang="en"><body>
        <p>Mock OIDC authorize</p>
        <a href="${redirectUrl.href}">Authorize</a>
      </body></html>`,
    );
  });

  app.post('/mock-oidc/oauth/access_token', async (c) => {
    const body = await c.req.parseBody();
    const grantType = body['grant_type'];
    if (grantType !== 'authorization_code') {
      return c.json({ error: 'unsupported_grant_type' }, 400);
    }

    const code = body['code'];
    const redirectUri = body['redirect_uri'];
    const clientId = body['client_id'];
    const clientSecret = body['client_secret'];
    const codeVerifier = body['code_verifier'];

    if (typeof code !== 'string') {
      return c.json({ error: 'invalid_request' }, 400);
    }

    const entry = authorizationCodes.get(code);
    if (!entry) {
      console.warn(
        'mock-oidc: unknown or reused authorization code:',
        code,
      );
      return c.json({ error: 'invalid_grant' }, 400);
    }
    authorizationCodes.delete(code); // single-use

    if (clientId !== entry.clientId) {
      console.warn(
        'mock-oidc: client_id mismatch:',
        clientId,
        '!=',
        entry.clientId,
      );
      return c.json({ error: 'invalid_client' }, 401);
    }

    if (redirectUri !== entry.redirectUri) {
      console.warn(
        'mock-oidc: redirect_uri mismatch:',
        redirectUri,
        '!=',
        entry.redirectUri,
      );
      return c.json({ error: 'invalid_grant' }, 400);
    }

    // PKCE (RFC 7636): verify code_verifier against the stored challenge.
    let pkceValid = false;
    if (entry.codeChallenge) {
      if (typeof codeVerifier !== 'string') {
        return c.json({ error: 'invalid_grant' }, 400);
      }
      pkceValid = b64url(await sha256(codeVerifier)) === entry.codeChallenge;
      if (!pkceValid) {
        console.warn('mock-oidc: PKCE verification failed');
        return c.json({ error: 'invalid_grant' }, 400);
      }
    }

    // Client authentication: secret when provided, PKCE otherwise.
    if (!pkceValid) {
      const credentials = getClientCredentials();
      if (
        clientId !== credentials.clientId ||
        clientSecret !== credentials.clientSecret
      ) {
        return c.json({ error: 'invalid_client' }, 401);
      }
    }

    const issuer = new URL(c.req.url);
    issuer.pathname = '/mock-oidc';

    const accessToken = randomToken();
    accessTokens.set(accessToken, entry);

    const idToken = await signIdToken(
      issuer.href,
      entry.clientId,
      entry.nonce,
    );

    return c.json({
      'access_token': accessToken,
      'token_type': 'Bearer',
      'expires_in': TOKEN_LIFETIME_SECONDS,
      'scope': entry.scope,
      'id_token': idToken,
    });
  });
}
