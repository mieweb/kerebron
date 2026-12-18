import * as process from 'node:process';

import {
  OAuthClientIdMetadataDocument,
  ProtectedResourceMetadata,
} from '@kerebron/editor/rfc';

// https://datatracker.ietf.org/doc/draft-ietf-oauth-client-id-metadata-document/
// /.well-known/oauth-client
export const rfcOauthClient = (
  serverUrl: string,
): OAuthClientIdMetadataDocument => {
  if (!process.env.OIDC_CLIENT_ID) {
    throw new Error('No OIDC_CLIENT_ID config');
  }
  if (!process.env.OIDC_REDIRECT_URI) {
    throw new Error('No OIDC_REDIRECT_URI config');
  }

  return {
    'client_id': process.env.OIDC_CLIENT_ID,
    'client_name': 'YJS',
    'client_uri': serverUrl.toString(),
    'redirect_uris': [
      process.env.OIDC_REDIRECT_URI,
    ],
    'grant_types': [
      'authorization_code',
    ],
    'response_types': [
      'code',
    ],
    'token_endpoint_auth_method': 'none',
  };
};

// RFC 8414
// /.well-known/oauth-protected-resource
export const rfc8414 = (serverUrl: string): ProtectedResourceMetadata => {
  const discovery_url =
    (process.env.OIDC_CORS_DISCOVERY_PROXY_URL
      ? '/cors/.well-known/openid-configuration'
      : '') || process.env.OIDC_DISCOVERY_URL;
  if (!discovery_url) {
    throw new Error(
      'No process.env.OIDC_DISCOVERY_URL or process.env.OIDC_CORS_DISCOVERY_PROXY_URL',
    );
  }

  return {
    'resource': serverUrl.toString(),
    'authorization_servers': [
      // discovery_url
    ],
    'scopes_supported': [
      'openid',
      'email',
    ],
    'bearer_methods_supported': [
      'header',
    ],
  };
};
