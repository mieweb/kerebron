import * as process from 'node:process';

import type { Hono } from 'hono';
import { proxy } from 'hono/proxy';

import { rfc8414, rfcOauthClient } from '@kerebron/extension-server-hono/rfc';
import { AuthorizationServerMetadata, OidcConfg } from '@kerebron/editor/rfc';

export function install(
  { app }: { app: Hono },
) {
  // https://datatracker.ietf.org/doc/draft-ietf-oauth-client-id-metadata-document/
  app.get('/.well-known/oauth-client', (c) => {
    const serverUrl = new URL(c.req.url);
    serverUrl.pathname = '';
    return c.json(rfcOauthClient(serverUrl.toString()));
  });

  // RFC 841
  app.get('/.well-known/oauth-protected-resource/yjs', (c) => {
    const serverUrl = new URL(c.req.url);
    serverUrl.pathname = '';
    return c.json(rfc8414(serverUrl.toString()));
  });

  // Custom joint config
  app.get('/.well-known/oauth-client-config/yjs', (c) => {
    const serverUrl = new URL(c.req.url);
    serverUrl.pathname = '';

    if (!process.env.OIDC_ISSUER) {
      throw new Error('No process.env.OIDC_ISSUER');
    }
    const discovery_url = (process.env.OIDC_CORS_DISCOVERY_PROXY_URL
      ? '/cors/.well-known/openid-configuration'
      : '') || process.env.OIDC_DISCOVERY_URL;
    if (!discovery_url) {
      throw new Error(
        'No process.env.OIDC_DISCOVERY_URL or process.env.OIDC_CORS_DISCOVERY_PROXY_URL',
      );
    }

    const config: OidcConfg = {
      issuer: process.env.OIDC_ISSUER,
      discovery_url,
      ...rfcOauthClient(serverUrl.toString()),
      ...rfc8414(serverUrl.toString()),
    };

    return c.json(config);
  });

  app.get('/auth/callback', async (c) => {
    const state = c.req.query('state');
    if ('string' === typeof state && state.startsWith('/example')) {
      const requestUrl = new URL(c.req.url);

      const redirectUrl = new URL(state, requestUrl.origin);
      redirectUrl.search = requestUrl.search;

      return c.redirect(
        redirectUrl.pathname + redirectUrl.search + redirectUrl.hash,
      );
    }

    return c.text('Invalid state', 400);
  });

  if (process.env.OIDC_CORS_DISCOVERY_PROXY_URL) { // Use for CORS
    const OIDC_CORS_DISCOVERY_PROXY_URL =
      process.env.OIDC_CORS_DISCOVERY_PROXY_URL;

    let cachedTokenEndpoint: string | null = null;
    const getTokenEndpoint = async (): Promise<string | null> => {
      if (cachedTokenEndpoint) return cachedTokenEndpoint;

      try {
        const response = await fetch(OIDC_CORS_DISCOVERY_PROXY_URL, {
          headers: { Accept: 'application/json' },
        });
        if (!response.ok) return null;

        const metadata: AuthorizationServerMetadata = await response.json();
        cachedTokenEndpoint = metadata.token_endpoint ?? null;
        return cachedTokenEndpoint;
      } catch (error) {
        console.error('OIDC token endpoint lookup failed:', error);
        return null;
      }
    };

    app.get('/cors/.well-known/openid-configuration', async (c) => {
      const origin = c.req.header('Origin');

      try {
        const response = await proxy(
          OIDC_CORS_DISCOVERY_PROXY_URL,
          {
            headers: {
              Accept: 'application/json',
            },
          },
        );

        const metadata: AuthorizationServerMetadata = await response.json();

        if (metadata.token_endpoint) {
          const requestUrl = new URL(c.req.url);
          metadata.token_endpoint = requestUrl.origin + '/cors/auth/token';
        }

        const headers = new Headers({
          'Content-Type': response.headers.get('Content-Type') ??
            'application/json',
          'Cache-Control': 'public, max-age=3600',
          'Vary': 'Origin',
        });

        if (origin) {
          headers.set('Access-Control-Allow-Origin', origin);
        }

        return new Response(JSON.stringify(metadata), {
          status: response.status,
          headers,
        });
      } catch (error) {
        console.error('OIDC discovery proxy failed:', error);
        return c.json({ error: 'Discovery proxy failed' }, 502);
      }
    });

    // Proxy for the upstream token endpoint (e.g. GitHub access_token).
    // The grant type travels in the request body, so authorization_code and
    // refresh_token grants both pass through unchanged.
    app.post('/cors/auth/token', async (c) => {
      const tokenEndpoint = await getTokenEndpoint();
      if (!tokenEndpoint) {
        return c.json({ error: 'No token endpoint' }, 502);
      }

      const origin = c.req.header('Origin');

      try {
        // GitHub requires client_secret on the token endpoint even with
        // PKCE, so the secret is injected server-side and never exposed
        // to the browser (public client, token_endpoint_auth_method 'none').
        const body = new URLSearchParams(await c.req.text());
        if (process.env.OIDC_CLIENT_SECRET) {
          body.set('client_secret', process.env.OIDC_CLIENT_SECRET);
        }

        const response = await proxy(tokenEndpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: body.toString(),
        });

        const headers = new Headers({
          'Content-Type': response.headers.get('Content-Type') ??
            'application/json',
          'Cache-Control': 'no-store',
          'Vary': 'Origin',
        });

        if (origin) {
          headers.set('Access-Control-Allow-Origin', origin);
        }

        return new Response(response.body, {
          status: response.status,
          headers,
        });
      } catch (error) {
        console.error('Token proxy failed:', error);
        return c.json({ error: 'Token proxy failed' }, 502);
      }
    });
  }
}
