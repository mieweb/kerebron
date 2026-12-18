import type { Hono } from 'hono';
import type { UpgradeWebSocket } from 'hono/ws';

import { HonoYjsMemAdapter } from '@kerebron/extension-server-hono/HonoYjsMemAdapter';

import { getUserInfo, verifyAccessToken } from './oidc.ts';
import type { UserInfo } from './oidc.ts';

const yjsAdapter = new HonoYjsMemAdapter();

export function install(
  { app, upgradeWebSocket }: { app: Hono; upgradeWebSocket: UpgradeWebSocket },
) {
  app.get(
    '/yjs/:room',
    async (c) => {
      try {
        const access_token = c.req.query('access_token');
        if (!access_token) {
          return c.json({ error: 'Missing access_token' }, 401);
        }

        // Validate token against the OIDC provider's JWKS
        const { claims, metadata } = await verifyAccessToken(access_token);

        // Fetch user data from the userinfo endpoint
        const user: UserInfo = metadata.userinfo_endpoint
          ? await getUserInfo(access_token, metadata.userinfo_endpoint)
          : {
            sub: claims.sub!,
            email: claims.email,
            name: claims.name,
          };

        console.log('OIDC user:', user);

        return upgradeWebSocket((c) => {
          const serverUrl = new URL(c.req.url);
          serverUrl.pathname = '';
          return yjsAdapter.upgradeWebSocket(c.req.param('room'), {
            email: user.email ?? claims.email,
            serverUrl: serverUrl.toString(),
          });
        })(c, async () => {});
      } catch (err) {
        console.error('WebSocket auth error:', err);
        throw err;
      }
    },
  );

  app.get('/api/rooms', (c) => {
    const retVal = yjsAdapter.getRoomNames();
    return c.json(retVal);
  });

  app.post('/api/rooms', (c) => {
    const roomId = String(Math.floor(100000 / Math.random()));
    yjsAdapter.addRoom(roomId);
    return c.json(roomId);
  });
}
