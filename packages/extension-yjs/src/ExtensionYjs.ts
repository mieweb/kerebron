import type { EditorState, Plugin, Transaction } from 'prosemirror-state';

import * as Y from 'yjs';

import { Extension } from '@kerebron/editor';
import type {
  CommandFactories,
  CommandFactory,
  CommandShortcuts,
} from '@kerebron/editor/commands';

import { icons } from '@kerebron/ui/icons';
import { Ui } from '@kerebron/ui';

import { ySyncPlugin } from './ySyncPlugin.ts';
import { yPositionPlugin } from './yPositionPlugin.ts';
import { redoCommand, undoCommand, yUndoPlugin } from './yUndoPlugin.ts';
import { ySyncPluginKey } from './keys.ts';

import type { CreateYjsProvider } from './YjsProvider.ts';
import { TemplatesRegistry } from '@kerebron/ui/templates';
import { RoomController } from '@kerebron/yjs/ui/RoomController';

declare module '@kerebron/editor/commands' {
  interface Commands<ReturnType = any> {
    /**
     * Change the current collaboration room
     *
     * @see /example/browser-yjs
     */
    changeRoom: (roomId: string) => ReturnType;
    /**
     * Leave the current collaboration room and disconnect its provider.
     *
     * @see /example/browser-yjs
     */
    leaveRoom: () => ReturnType;
    /**
     * Returns the current Yjs snapshot (encoded state vector diff) of the document.
     *
     * @param promise The snapshot is returned using async.
     */
    getYSnapshot: ({ resolve, reject }: {
      resolve: (snapshot: Uint8Array) => void;
      reject: (reason: any) => void;
    }) => ReturnType;
    /**
     * Restores the document from a Yjs snapshot.
     *
     * @param opts `prevSnapshot` is the state before the change, `snapshot` the target state.
     */
    setYSnapshot: (opts: {
      prevSnapshot: Uint8Array;
      snapshot: Uint8Array;
    }) => ReturnType;
    /** Reset the Yjs snapshot state to the current document. */
    resetYSnapshot: () => ReturnType;
  }
}

export interface YjsConfig {
  createYjsProvider?: CreateYjsProvider;
  addMenu?: boolean;
  fieldName: string;
}

export class ExtensionYjs extends Extension {
  name = 'yjs';

  override overrides = ['history'];
  requires = ['remote-selection'];

  constructor(public override config: YjsConfig) {
    super();
  }

  override getCommandFactories(): Partial<CommandFactories> {
    const changeRoom: CommandFactory = (roomId: string) => {
      return (state: EditorState, dispatch?: (tr: Transaction) => void) => {
        const tr = state.tr;
        tr.setMeta(ySyncPluginKey, { changeRoom: { roomId } });

        if (dispatch) {
          dispatch(tr);
        }

        return true;
      };
    };

    const leaveRoom: CommandFactory = () => {
      return (state: EditorState, dispatch?: (tr: Transaction) => void) => {
        const tr = state.tr;
        tr.setMeta(ySyncPluginKey, { leaveRoom: true });

        if (dispatch) {
          dispatch(tr);
        }

        return true;
      };
    };

    const getYDoc: CommandFactory = (
      { resolve, reject }: {
        resolve: (doc: Y.Doc) => void;
        reject: (reason: any) => void;
      },
    ) => {
      return (state: EditorState, dispatch?: (tr: Transaction) => void) => {
        const tr = state.tr;
        tr.setMeta(ySyncPluginKey, { getYDoc: { resolve, reject } });
        if (dispatch) {
          dispatch(tr);
        }
        return true;
      };
    };

    const getYSnapshot: CommandFactory = (
      { resolve, reject }: {
        resolve: (snapshot: Uint8Array) => void;
        reject: (reason: any) => void;
      },
    ) => {
      return (state: EditorState, dispatch?: (tr: Transaction) => void) => {
        const tr = state.tr;
        tr.setMeta(ySyncPluginKey, { getYSnapshot: { resolve, reject } });
        if (dispatch) {
          dispatch(tr);
        }
        return true;
      };
    };

    const setYSnapshot: CommandFactory = (
      opts: { prevSnapshot: Uint8Array; snapshot: Uint8Array },
    ) => {
      return (state: EditorState, dispatch?: (tr: Transaction) => void) => {
        const tr = state.tr;
        tr.setMeta(ySyncPluginKey, { setYSnapshot: opts });
        if (dispatch) {
          dispatch(tr);
        }
        return true;
      };
    };

    const resetYSnapshot: CommandFactory = () => {
      return (state: EditorState, dispatch?: (tr: Transaction) => void) => {
        const tr = state.tr;
        tr.setMeta(ySyncPluginKey, { resetYSnapshot: true });
        if (dispatch) {
          dispatch(tr);
        }
        return true;
      };
    };

    return {
      getYDoc,
      changeRoom,
      leaveRoom,
      'undo': () => undoCommand,
      'redo': () => redoCommand,
      getYSnapshot,
      setYSnapshot,
      resetYSnapshot,
    };
  }

  override getKeyboardShortcuts(): Partial<CommandShortcuts> {
    return {
      'Mod-z': 'undo',
      'Mod-y': 'redo',
    };
  }

  override getProseMirrorPlugins(): Plugin[] {
    return [
      ySyncPlugin(this.editor, {
        createYjsProvider: this.config.createYjsProvider!,
        fieldName: this.config.fieldName,
      }),
      yPositionPlugin(this.editor),
      yUndoPlugin(),
    ];
  }

  override created(): void {
    if (this.config.addMenu) {
      const ui: Ui = this.editor.di.resolve('ui');

      const controller = new RoomController();

      this.editor.addEventListener('ready', () => {
        const menuFile = {
          type: 'item',
          id: 'yjs-room',
          title: 'YJS Room',
          icon: icons.user,
          action: async (_editor) => {
            const popup = ui.createPopup({
              anchorId: '--menuitem-more-tools',
              layer: 'toplayer',
              group: 'menu',
            });
            popup.addEventListener('remove', () => {
              // popup = undefined;
            });

            controller.bindEvents(popup);
            await controller.init();

            const templates: TemplatesRegistry = this.editor.di.resolve(
              'templates',
            );

            const renderForm = () => {
              ui.setPopupContent(
                popup,
                templates['room-selector'](controller),
              );
            };

            renderForm();

            controller.addEventListener('kerebron:room-change', (event) => {
              if (controller.roomID) {
                this.editor.chain().changeRoom(controller.roomID).run();
              }

              renderForm();
              popup.remove();
            });
            globalThis.addEventListener('kerebron:user-change', (event) => {
              if (event instanceof CustomEvent && event.detail.user) {
                this.editor.chain().changeUser(event.detail.user).run();
              }

              renderForm();
              popup.remove();
            });

            if (controller.roomID) {
              this.editor.chain().changeRoom(controller.roomID).run();
            }
            if (controller.user) {
              this.editor.chain().changeUser(controller.user).run();
            }

            return true;
          },
        };

        this.editor.run.addMenuItem(menuFile, 0, 'tray');
      });
    }
  }
}
