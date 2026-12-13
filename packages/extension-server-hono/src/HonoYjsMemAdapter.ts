import * as process from 'node:process';

import { WSContext, WSEvents } from 'hono/ws';

import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as authProtocol from 'y-protocols/auth';

import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';

import { OidcConfg } from '@kerebron/editor/rfc';

import { HonoWsAdapter } from './mod.ts';
import { rfc8414, rfcOauthClient } from './rfc.ts';

export const messageType = {
  sync: 0,
  awareness: 1,
  auth: 2,
};

export const docs: Map<string, Y.Doc> = new Map();

const gcEnabled = false;

/**
 * Gets a Y.Doc by name, whether in memory or on disk
 *
 * @param {string} docname - the name of the Y.Doc to find or create
 * @param {boolean} gc - whether to allow gc on the doc (applies only when created)
 * @return {WSSharedDoc}
 */
export const getYDoc = (docname: string, gc = true): Y.Doc => {
  if (docs.has(docname)) {
    return docs.get(docname);
  }
  const ydoc = new Y.Doc({ gc: gcEnabled });
  ydoc.gc = gc;
  // if (persistence !== null) {
  //   persistence.bindState(docname, doc)
  // }
  docs.set(docname, ydoc);
  return ydoc;
};

export class SocketContext {
  public readonly controlledIds: Set<number> = new Set();

  constructor(public readonly room: Room, public readonly socket: WebSocket) {
  }
}

export class Room {
  public readonly socketContexts: Map<WebSocket, SocketContext> = new Map();
  awareness: awarenessProtocol.Awareness;

  constructor(public readonly roomName: string, public readonly doc: Y.Doc) {
    this.awareness = new awarenessProtocol.Awareness(doc);
    this.awareness.setLocalState(null);
    this.awareness.on(
      'update',
      (
        { added, updated, removed }: {
          added: number[];
          updated: number[];
          removed: number[];
        },
        conn: WebSocket,
      ) => {
        const changedClients = added.concat(updated, removed);
        if (conn !== null) {
          const socketContext = this.socketContexts.get(conn);
          if (socketContext) {
            added.forEach((clientID) => {
              socketContext.controlledIds.add(clientID);
            });
            removed.forEach((clientID) => {
              socketContext.controlledIds.delete(clientID);
            });
          }
        }
        // broadcast awareness update
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, messageType.awareness);
        encoding.writeVarUint8Array(
          encoder,
          awarenessProtocol.encodeAwarenessUpdate(
            this.awareness,
            changedClients,
          ),
        );
        const buff = encoding.toUint8Array(encoder);
        for (const socket of this.socketContexts.keys()) {
          socket.send(buff);
        }
      },
    );

    doc.on(
      'update',
      (update) => {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, messageType.sync);
        syncProtocol.writeUpdate(encoder, update);
        const message = encoding.toUint8Array(encoder);
        for (const socket of this.socketContexts.keys()) {
          socket.send(message);
        }
      },
    );
  }

  destroy() {
    this.awareness.destroy();
  }
}

const rooms: Map<string, Room> = new Map();

export class HonoYjsMemAdapter implements HonoWsAdapter {
  readonly sockets: Map<WebSocket, SocketContext> = new Map();
  readonly rooms: Map<string, Room>;
  readonly roomNames: Set<string> = new Set();

  constructor() {
    this.rooms = rooms;
  }

  destroy() {
    for (const [_roomId, room] of this.rooms) {
      room.destroy();
    }
  }

  getRoomNames() {
    return Array.from(this.roomNames);
  }

  addRoom(roomName: string) {
    this.roomNames.add(roomName);
  }

  upgradeWebSocket(
    roomName: string,
    auth: { email?: string; serverUrl: string },
  ): WSEvents<WebSocket> {
    const doc = getYDoc(roomName, gcEnabled);

    return {
      onOpen: (evt: Event, wsContext: WSContext<WebSocket>) => {
        if (!wsContext.raw) {
          return;
        }

        if (!auth.email) {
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
            ...rfcOauthClient(auth.serverUrl.toString()),
            ...rfc8414(auth.serverUrl.toString()),
          };

          const encoder = encoding.createEncoder();
          encoding.writeVarUint(encoder, messageType.auth);
          authProtocol.writePermissionDenied(
            encoder,
            JSON.stringify(config),
          );
          this.send(wsContext.raw, encoding.toUint8Array(encoder));
          return;
        }

        if (!this.rooms.has(roomName)) {
          this.rooms.set(roomName, new Room(roomName, doc));
        }
        this.addRoom(roomName);
        const room = this.rooms.get(roomName)!;

        const socketContext = new SocketContext(room, wsContext.raw);
        this.sockets.set(wsContext.raw, socketContext);
        room.socketContexts.set(wsContext.raw, socketContext);

        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, messageType.sync);
        syncProtocol.writeSyncStep1(encoder, doc);
        this.send(wsContext.raw, encoding.toUint8Array(encoder));
        const awarenessStates = room.awareness.getStates();
        if (awarenessStates.size > 0) {
          const encoder = encoding.createEncoder();
          encoding.writeVarUint(encoder, messageType.awareness);
          encoding.writeVarUint8Array(
            encoder,
            awarenessProtocol.encodeAwarenessUpdate(
              room.awareness,
              Array.from(awarenessStates.keys()),
            ),
          );
          this.send(wsContext.raw, encoding.toUint8Array(encoder));
        }
        // this.#forceReady();
      },
      onError: (evt: Event, wsContext: WSContext<WebSocket>) => {
        if (evt instanceof ErrorEvent) {
          if (evt.message.indexOf('Connection reset by peer') > -1) {
            return;
          }
          if (evt.message.indexOf('No response from ping frame.') > -1) {
            return;
          }
          console.warn(
            new Error('HonoYjsMemAdapter.onError: ' + evt.message, {
              cause: evt.error,
            }),
          );
        }
      },
      onMessage: (message, wsContext: WSContext<WebSocket>) => {
        if (!wsContext.raw) {
          return;
        }
        this.receiveMessage(
          new Uint8Array(message.data as ArrayBuffer),
          wsContext.raw,
        );
      },
      onClose: (event, wsContext: WSContext<WebSocket>) => {
        if (!wsContext.raw) {
          return;
        }
        this.#removeSocket(wsContext.raw);
      },
    };
  }

  send(conn: WebSocket, m: Uint8Array) {
    if (
      conn.readyState !== WebSocket.CONNECTING &&
      conn.readyState !== WebSocket.OPEN
    ) {
      this.#terminate(conn);
    }
    conn.send(m);
  }

  receiveMessage(messageBytes: Uint8Array, conn: WebSocket) {
    try {
      const socketContext = this.sockets.get(conn);
      if (!socketContext) {
        return;
      }

      const room = socketContext.room;

      const encoder = encoding.createEncoder();
      const decoder = decoding.createDecoder(messageBytes);
      const type = decoding.readVarUint(decoder);
      switch (type) {
        case messageType.sync:
          encoding.writeVarUint(encoder, messageType.sync);
          syncProtocol.readSyncMessage(decoder, encoder, room.doc, conn);

          // If the `encoder` only contains the type of reply message and no
          // message, there is no need to send the message. When `encoder` only
          // contains the type of reply, its length is 1.
          if (encoding.length(encoder) > 1) {
            this.send(conn, encoding.toUint8Array(encoder));
          }
          break;
        case messageType.awareness: {
          awarenessProtocol.applyAwarenessUpdate(
            room.awareness,
            decoding.readVarUint8Array(decoder),
            conn,
          );
          break;
        }
      }
    } catch (err) {
      console.error(err);
      // room.doc.emit('error', [err]);
    }
  }

  #terminate(socket: WebSocket) {
    this.#removeSocket(socket);
    socket.close();
  }

  #removeSocket(conn: WebSocket) {
    const socketContext = this.sockets.get(conn);
    if (socketContext) {
      const room = socketContext.room;
      room.socketContexts.delete(socketContext.socket);
      awarenessProtocol.removeAwarenessStates(
        room.awareness,
        Array.from(socketContext.controlledIds),
        null,
      );

      if (room.socketContexts.size === 0) {
        // TODO save to persistence
        // TODO Destroy room
      }
      this.sockets.delete(conn);
    }
  }
}
