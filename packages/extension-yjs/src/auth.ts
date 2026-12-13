import { validateIdToken } from '@kerebron/editor/jwt';
import {
  Claims,
  JsonWebKeySet,
  Metadata,
  OidcConfg,
  OidcTransaction,
  TokenResponse,
} from '@kerebron/editor/rfc';
import { WebsocketProvider } from '@kerebron/yjs/WebsocketProvider';
import { User } from '@kerebron/editor/user';

export interface OidcCredentials {
  issuer: string;
  claims: Claims;
  access_token: string;
  expires_at: number;
}

const EXPIRY_MARGIN_MS = 60_000;

const b64url = (bytes: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

const randomString = (length = 32) => {
  const bytes = crypto.getRandomValues(
    new Uint8Array(length),
  );
  return b64url(bytes.buffer);
};

const sha256 = (value: string): Promise<ArrayBuffer> =>
  crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(value),
  );

export async function fetchConfig(configUrl: string): Promise<OidcConfg> {
  const response = await fetch(configUrl);
  if (!response.ok) throw new Error('Discovery failed');

  const config: OidcConfg = await responseJson(response);
  if (!config.discovery_url) {
    throw new Error('No config.discovery_url');
  }

  return config;
}

async function discover(config: OidcConfg): Promise<Metadata> {
  const response = await fetch(config.discovery_url);
  if (!response.ok) throw new Error('Discovery failed');

  const metadata = await responseJson(response);
  if (metadata.issuer !== config.issuer) {
    throw new Error(
      `OIDC issuer mismatch "${metadata.issuer}" !== "${config.issuer}"`,
    );
  }

  return metadata;
}

export async function oidcLogin(configUrl: string, state: string) {
  const config: OidcConfg = await fetchConfig(configUrl);
  const metadata = await discover(config);

  if (metadata.authorization_endpoint) {
    const verifier = randomString(64);
    const challenge = b64url(await sha256(verifier));

    const nonce = randomString();

    const params = new URLSearchParams({
      client_id: config.client_id,
      redirect_uri: config.redirect_uris![0],
      response_type: 'code',
      scope: 'openid profile email',
      state,
      nonce,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    });

    const transaction: OidcTransaction = {
      verifier,
      nonce,
      state,
    };

    sessionStorage.setItem(
      'kerebron:oidc-transaction',
      JSON.stringify(transaction),
    );

    await new Promise((res) => setTimeout(res, 1000));
    globalThis.location.assign(
      `${metadata.authorization_endpoint}?${params.toString()}`,
    );

    return;
  }
}

async function responseJson(response: Response) {
  const contentType = response.headers.get('content-type') || '';
  const text = await response.text();

  if (contentType.includes('application/x-www-form-urlencoded')) {
    return Object.fromEntries(new URLSearchParams(text));
  }

  try {
    const params = new URLSearchParams(text);

    return JSON.parse(text);
  } catch (err) {
    throw new Error((err as any).message || 'Error parsing JSON', {
      cause: text,
    });
  }
}

export async function oidcCallback(
  configUrl: string,
  code: string,
  returnedState: string,
): Promise<OidcCredentials> {
  const config: OidcConfg = await fetchConfig(configUrl);
  const metadata = await discover(config);

  const params = new URLSearchParams(location.search);

  const error = params.get('error');
  if (error) {
    throw new Error(`OIDC error: ${error}`);
  }

  let transaction: OidcTransaction | undefined;
  try {
    transaction = JSON.parse(
      sessionStorage.getItem('kerebron:oidc-transaction') || 'undefined',
    );
  } catch {
    console.log(
      'adadasdasd',
      sessionStorage.getItem('kerebron:oidc-transaction'),
    );
    sessionStorage.removeItem('kerebron:oidc-transaction');
  }

  sessionStorage.removeItem('kerebron:oidc-transaction');

  if (!transaction || transaction.state !== returnedState) {
    throw new Error('Invalid state');
  }

  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: config.client_id,
    code,
    redirect_uri: config.redirect_uris![0],
    code_verifier: transaction.verifier,
  });

  const response = await fetch(metadata.token_endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body,
  });

  if (!response.ok) {
    throw new Error('Token exchange failed');
  }

  const tokens: TokenResponse = await responseJson(response);
  if (!tokens.id_token) {
    throw new Error('No id_token', { cause: JSON.stringify(tokens, null, 2) });
  }

  const jwksResponse = await fetch(metadata.jwks_uri);
  if (!jwksResponse.ok) throw new Error('JWKS retrieval failed');

  const jwks: JsonWebKeySet = await jwksResponse.json();

  const claims = await validateIdToken(
    tokens.id_token,
    transaction.nonce,
    config,
    metadata,
    jwks,
  );

  if (typeof tokens.access_token !== 'string') {
    throw new Error('Missing access token');
  }

  const expiresIn = typeof tokens.expires_in === 'number'
    ? tokens.expires_in * 1000
    : 0;

  return {
    issuer: metadata.issuer,
    claims,
    access_token: tokens.access_token,
    expires_at: Date.now() + expiresIn,
  };
}

export async function auth(provider: WebsocketProvider): Promise<boolean> {
  if (!globalThis.location) {
    return false;
  }

  const sessionStorage = globalThis.sessionStorage;
  const location = globalThis.location;

  const params = new URLSearchParams(location.search);
  console.log('auth', params);

  try {
    const credentials = JSON.parse(
      sessionStorage?.getItem('kerebron:oidc-credentials') || '{}',
    );
    if (
      credentials.access_token &&
      Date.now() < credentials.expires_at - EXPIRY_MARGIN_MS
    ) {
      provider.params['access_token'] = credentials.access_token;
      return true;
    }

    sessionStorage?.removeItem('kerebron:oidc-credentials');
  } catch (err) {
    console.error(
      'kerebron:oidc-credentials',
      sessionStorage?.getItem('kerebron:oidc-credentials'),
    );

    sessionStorage?.removeItem('kerebron:oidc-credentials');
  }

  if (params.has('code') || params.has('error')) {
    const code = params.get('code') || '';
    const state = params.get('state') || '';
    try {
      if (!code || !state) {
        throw new Error('Missing authorization response');
      }

      const credentials = await oidcCallback(
        '/.well-known/oauth-client-config/yjs',
        code,
        state,
      );

      sessionStorage?.setItem(
        'kerebron:oidc-credentials',
        JSON.stringify(credentials),
      );

      if (credentials.claims.sub && credentials.claims.name) {
        const user: User = {
          id: credentials.claims.sub,
          name: credentials.claims.name,
          canLogout: true,
        };
        const event = new CustomEvent('kerebron:user-change', {
          detail: user,
        });
        globalThis.dispatchEvent(event);
      }

      setTimeout(() => {
        if (state.startsWith(location.pathname)) {
          globalThis.history.replaceState(
            {},
            '',
            location.pathname + '#' + (state.split('#')[1] || ''),
          );
        }
      }, 100);

      provider.params['access_token'] = credentials.access_token;
      return true;
    } catch (err) {
      console.log('Callback error', err);

      if ((err as any)?.message?.indexOf('Invalid state') > -1) {
        await new Promise((res) => setTimeout(res, 1000));

        globalThis.history.replaceState(
          {},
          '',
          location.pathname + '#' +
            (state.split('#')[1] || ''),
        );
      }

      throw err;
    }
  }

  if (!confirm('Do you want to login?')) {
    return false;
  }

  const state = location.pathname + location.hash;

  await oidcLogin(
    '/.well-known/oauth-client-config/yjs',
    state,
  );

  return false;
}
