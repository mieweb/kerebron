import * as process from 'node:process';

import { verifyJwtSignature } from '@kerebron/editor/jwt';
import type {
  AuthorizationServerMetadata,
  Claims,
  JsonWebKeySet,
} from '@kerebron/editor/rfc';

/**
 * OpenID Connect UserInfo response (standard claims).
 * https://openid.net/specs/openid-connect-core-1_0.html#UserInfo
 */
export interface UserInfo {
  /** Subject - unique user ID at the issuer */
  sub: string;
  name?: string;
  given_name?: string;
  family_name?: string;
  preferred_username?: string;
  email?: string;
  email_verified?: boolean;
  picture?: string;
  locale?: string;
  [claim: string]: unknown;
}

let cachedMetadata: OidcProviderMetadata | null = null;
let cachedJwks: JsonWebKeySet | null = null;

export type OidcProviderMetadata = AuthorizationServerMetadata & {
  jwks_uri: string;
};

export async function getOidcMetadata(): Promise<OidcProviderMetadata> {
  if (cachedMetadata) return cachedMetadata;

  const discoveryUrl = process.env.OIDC_DISCOVERY_URL;
  if (!discoveryUrl) {
    throw new Error('No process.env.OIDC_DISCOVERY_URL');
  }

  const response = await fetch(discoveryUrl, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) {
    throw new Error(`OIDC discovery failed: ${response.status}`);
  }

  const metadata: AuthorizationServerMetadata = await response.json();

  const jwksUri = metadata.jwks_uri;
  if (!jwksUri) {
    throw new Error('OIDC JWKS URI missing');
  }

  const provider: OidcProviderMetadata = { ...metadata, jwks_uri: jwksUri };
  cachedMetadata = provider;
  return provider;
}

async function getJwks(jwksUri: string): Promise<JsonWebKeySet> {
  if (cachedJwks) return cachedJwks;

  const jwksUrl = new URL(jwksUri);
  if (jwksUrl.protocol !== 'https:') {
    throw new Error('JWKS must use HTTPS');
  }

  const response = await fetch(jwksUrl, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) {
    throw new Error(`JWKS retrieval failed: ${response.status}`);
  }

  const jwks: JsonWebKeySet = await response.json();
  cachedJwks = jwks;
  return jwks;
}

export async function verifyAccessToken(
  accessToken: string,
): Promise<{ claims: Claims; metadata: OidcProviderMetadata }> {
  if (
    typeof accessToken !== 'string' ||
    accessToken.length === 0 ||
    accessToken.length > 16384
  ) {
    throw new Error('Invalid access token');
  }

  const metadata = await getOidcMetadata();
  const jwks = await getJwks(metadata.jwks_uri);
  const claims = await verifyJwtSignature(accessToken, jwks);

  const now = Math.floor(Date.now() / 1000);

  if (claims.iss !== process.env.OIDC_ISSUER) {
    throw new Error('Invalid issuer');
  }

  if (typeof claims.sub !== 'string' || claims.sub.length === 0) {
    throw new Error('Invalid subject');
  }

  if (!Number.isFinite(claims.exp) || claims.exp <= now) {
    throw new Error('Token expired');
  }

  if (!Number.isFinite(claims.iat) || claims.iat > now + 60) {
    throw new Error('Invalid issued-at time');
  }

  if (
    claims.nbf !== undefined &&
    (!Number.isFinite(claims.nbf) || claims.nbf > now + 60)
  ) {
    throw new Error('Token not yet valid');
  }

  return { claims, metadata };
}

export async function getUserInfo(
  accessToken: string,
  userinfoEndpoint: string,
): Promise<UserInfo> {
  const response = await fetch(userinfoEndpoint, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) {
    throw new Error(`User info failed: ${response.status}`);
  }
  return response.json();
}
