import { Node as PmNode } from 'prosemirror-model';
import { TextSelection, type Transaction } from 'prosemirror-state';
import {
  Decoration,
  DecorationAttrs,
  DecorationSource,
  EditorView,
  NodeView,
  NodeViewConstructor,
} from 'prosemirror-view';

import { CoreEditor } from '@kerebron/editor';
import { getRuntimeUri } from '@kerebron/editor/uri';
import { Workspace } from '@kerebron/workspace';
import type { GetLocalPos } from '@kerebron/ui/utilities/dom';

import { CodeCrock, CodeReplaceEvent, Position } from './CodeCrock.ts';
import { TreeSitterHighlighter } from './TreeSitterHighlighter.ts';
import { DecorationInline, Decorator } from './Decorator.ts';
import { refreshNumbers } from './codeCrockLineNumbers.ts';
import { NodeCodeCrockConfig } from './NodeCodeCrock.ts';
import {
  applyChangeOverPos,
  computeChange,
  forwardSelection,
  mapCompositionEditThrough,
  type OffsetMapper,
  performSnapshot,
} from './utils.ts';
import {
  addEditable,
  addLanguageDropDown,
  addLineNumbers,
  CodeNodeView,
} from './ui.ts';

export class NodeViewCodeCrock implements NodeView, CodeNodeView {
  node: PmNode;
  readonly view: EditorView;
  readonly getPos: () => number | undefined;

  dom: HTMLDivElement;
  codeCrock: CodeCrock;
  editable: HTMLDivElement;
  highlighter: TreeSitterHighlighter;
  decorator: Decorator;
  languageDropDown: HTMLSelectElement;
  lineNumbers: HTMLElement;

  lang: string;
  workspace: Workspace;

  pendingSelection?: Position;
  compositionMappers: OffsetMapper[] = [];
  private readonly lifecycleController = new AbortController();

  constructor(
    public readonly editor: CoreEditor,
    public readonly config: NodeCodeCrockConfig,
    ...args: Parameters<NodeViewConstructor>
  ) {
    this.node = args[0];
    this.view = args[1];
    this.getPos = args[2];

    this.lang = this.node.attrs.lang || 'plaintext';

    this.workspace = editor.di.resolve('workspace')!;

    const dom = document.createElement('div');
    this.dom = dom;
    dom.className = 'codecrock-root';

    this.languageDropDown = addLanguageDropDown(this);

    const root = (editor.view && 'root' in editor.view)
      ? editor.view.root
      : document || document;

    const { codeCrock, editable } = addEditable(this, editor);
    this.editable = editable;
    const getLocalPos: GetLocalPos = (textOffset: number) => {
      const element = this.editable;
      const nodePos = this.getPos() || 0;
      const precisePos = nodePos + 1 + textOffset;

      return {
        pos: precisePos,
        nodePos,
        node: this.node,
        textOffset,
        element,
      };
    };
    (editable as any).getLocalPos = getLocalPos;

    this.codeCrock = codeCrock;

    // While composing, update() accepts external doc changes without
    // syncing the DOM, so the compositionend diff is expressed in the text
    // from compositionstart. Map it through the external changes recorded
    // transaction by transaction (see the transaction listener below and
    // the compositionstart listener on this.editable) before it is applied,
    // otherwise stale offsets can throw or spill into a following node.
    this.codeCrock.mapCompositionEdit = (edit) =>
      mapCompositionEditThrough(edit, this.compositionMappers.splice(0));

    this.editable.addEventListener('compositionstart', () => {
      this.compositionMappers.length = 0;
    }, { signal: this.lifecycleController.signal });

    this.editor.addEventListener('transaction', (event) => {
      if (!this.codeCrock.composing) return;
      const tr = (event as CustomEvent<{ transaction?: Transaction }>).detail
        ?.transaction;
      if (!tr?.docChanged) return;
      const startNew = this.getPos();
      if (startNew === undefined) return;
      // Position of the block start in the transaction's pre-state doc.
      const startOld = tr.mapping.invert().map(startNew, -1);
      const baseOld = startOld + 1;
      const baseNew = startNew + 1;
      const newLen = this.node.textContent.length;
      const mapping = tr.mapping;
      this.compositionMappers.push((offset) => {
        const mapped = mapping.map(baseOld + offset, -1) - baseNew;
        return Math.max(0, Math.min(mapped, newLen));
      });
    }, { signal: this.lifecycleController.signal });

    this.codeCrock.addEventListener('selectionchange', () => {
      forwardSelection(this.codeCrock, this.view, this.getPos, this.node);
    });

    this.codeCrock.addEventListener('code-replace', (event) => {
      if (event instanceof CodeReplaceEvent) {
        const change = event.detail;
        const pos = this.getPos();
        if ('undefined' !== typeof pos) {
          const start = pos + 1;

          let pmTr = this.view.state.tr;
          pmTr = pmTr.replaceWith(
            start + Math.min(change.from, change.to),
            start + Math.max(change.from, change.to),
            change.text ? this.view.state.schema.text(change.text) : [],
          );

          const selection = change.selection;
          if (selection) {
            const anchor = start + selection.start;
            const head = start + selection.end;
            pmTr = pmTr.setSelection(
              selection.dir === '<-'
                ? TextSelection.create(pmTr.doc, anchor, head)
                : TextSelection.create(pmTr.doc, head, anchor),
            );
          }

          this.pendingSelection = selection;
          this.view.dispatch(pmTr);
          this.pendingSelection = undefined;

          const { version, getContentMapper } = performSnapshot(
            this,
            this.codeCrock,
          );

          const uri = getRuntimeUri(this.node);
          if (uri) {
            this.workspace.modifyFile({
              lang: this.lang,
              uri,
              version,
              getContentMapper,
              getPos: () => this.getPos(),
            });
          }
        }
      }
    });

    this.highlighter = new TreeSitterHighlighter(this.editor.config.assetLoad!);
    this.decorator = new Decorator();

    this.lineNumbers = addLineNumbers(this, this.editable);
  }

  setLang(lang: string) {
    this.languageDropDown.value = lang || '';
    this.lang = lang;

    const { version, getContentMapper } = performSnapshot(this, this.codeCrock);

    const uri = getRuntimeUri(this.node);
    if (uri) {
      this.workspace.openFile({
        uri,
        lang,
        version,
        getContentMapper,
        getPos: () => this.getPos(),
      });
    }

    this.highlighter.init(lang)
      .then(() => {
        this.highlight(this.editable);
      });
  }

  init() {
    this.codeCrock.updateCode(this.node.textContent);
    if (this.node.attrs.lang) {
      this.setLang(this.node.attrs.lang);
    }
  }

  setSelection(anchor: number, head: number) {
    this.editable.focus();

    const posJar: Position = {
      start: Math.min(anchor, head),
      end: Math.max(anchor, head),
      dir: (anchor <= head) ? '->' : '<-',
    };
    this.codeCrock.restore(posJar);
  }

  highlight(editable: HTMLElement) {
    const pos = this.codeCrock.save();

    if (!this.highlighter) {
      editable.innerHTML = editable.textContent;
    } else {
      const content = editable.textContent;
      editable.innerHTML =
        this.highlighter.highlight(content, this.decorator) ||
        content;
    }

    this.codeCrock.restore(pos);

    refreshNumbers(this.lineNumbers, editable);
    this.decorator.refresh();
  }

  update(
    updateNode: PmNode,
    decorations: readonly Decoration[],
    innerDecorations: DecorationSource,
  ) {
    if (updateNode.attrs.type !== this.node.attrs.type) {
      return false; // recreate NodeView
    }

    const { state } = this.view;
    const pos = this.getPos();

    const isSelected = pos &&
      state.selection.from <= pos &&
      state.selection.to >= pos + updateNode.nodeSize;

    const codeDecorations: Decoration[] = [];

    innerDecorations
      .forEachSet((set) =>
        set.find()
          .map((d) => {
            codeDecorations.push(d);
          })
      );

    const decors: DecorationInline[] = [];

    for (const cd of codeDecorations) {
      const attrs: DecorationAttrs = (cd as any).type.attrs || {};

      if (cd.spec?.refresh) {
        this.decorator.refreshers.push(cd.spec?.refresh);
      }

      decors.push({
        startIndex: cd.from,
        endIndex: cd.to,
        attrs: Object.fromEntries(
          Object.entries(attrs).map((e) => [e[0], e[1] || '']),
        ),
        toDOM: (cd as any).type.toDOM,
      });
    }

    this.decorator.decorationGroups.diag = decors;

    const oldNode = this.node;

    if (this.codeCrock.composing) {
      this.node = updateNode;
      return true;
    }

    const content = this.codeCrock.toString();

    const change = computeChange(
      content,
      updateNode.textContent,
    );

    if (change) {
      const savedPos = this.codeCrock.save();
      const pos = this.pendingSelection ?? applyChangeOverPos(savedPos, change);
      this.codeCrock.updateCode(updateNode.textContent);
      if (pos) {
        this.codeCrock.restore(pos);
      }
    } else {
      this.codeCrock.forceHighlight();
    }

    this.node = updateNode;
    if (updateNode.attrs.lang !== oldNode.attrs.lang) {
      this.setLang(updateNode.attrs.lang);
    }

    return true;
  }

  selectNode() {
    this.dom.classList.add('focused');
    this.editable.focus();
  }

  deselectNode() {
    this.dom.classList.remove('focused');
  }

  stopEvent(event: Event) {
    switch (event.type) {
      case 'keydown': {
        const { key, metaKey, ctrlKey, altKey } = event as KeyboardEvent;
        if (metaKey || ctrlKey || altKey) return false;
        return key === 'Enter' || key === 'Backspace' || key === 'Delete' ||
          key.startsWith('Arrow');
      }
      case 'keyup':
      case 'keypress':
      case 'beforeinput': {
        const { inputType } = event as InputEvent;
        return inputType !== 'historyUndo' && inputType !== 'historyRedo';
      }
      case 'input':
      case 'compositionstart':
      case 'compositionupdate':
      case 'compositionend':
      case 'paste':
      case 'cut':
      case 'copy':
      case 'dragstart':
      case 'dragover':
      case 'drop':
        // Text editing events are handled by CodeCrock itself.
        return true;
      default:
        return false;
    }
  }

  ignoreMutation() {
    return true;
  }

  destroy() {
    const uri = getRuntimeUri(this.node);
    if (uri) {
      this.workspace.closeFile(uri);
    }
    this.codeCrock.destroy();
  }
}
