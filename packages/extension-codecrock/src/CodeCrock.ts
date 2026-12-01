import { debounce } from '@kerebron/editor/utilities';

const globalWindow = globalThis as unknown as typeof window;

type Options = {
  tab: string;
  indentOn: RegExp;
  moveToNewLine: RegExp;
  spellcheck: boolean;
  catchTab: boolean;
  preserveIdent: boolean;
  addClosing: boolean;
  readOnly?: boolean;
  window: typeof window;
  autoclose: {
    open: string;
    close: string;
  };
};

export interface CodeTransaction {
  type: 'replace';
  from: number;
  to: number;
  text: string;
  selection?: Position;
}

export class CodeReplaceEvent extends CustomEvent<CodeTransaction> {
  constructor(detail: CodeTransaction) {
    super('code-replace', {
      detail,
    });
  }
}

const isNavKey = (event: KeyboardEvent) => {
  return event.key.startsWith('Arrow') ||
    event.key === 'Home' ||
    event.key === 'End' ||
    event.key === 'PageUp' ||
    event.key === 'PageDown';
};

export type Position = {
  start: number;
  end: number;
  dir?: '->' | '<-';
};

function findPreviousWordBoundary(text: string, pos: number) {
  const match = text.slice(0, pos).match(/\S+\s*$/);
  return match ? pos - match[0].length : 0;
}

function findNextWordBoundary(text: string, pos: number) {
  const match = text.slice(pos).match(/^\s*\S+\s*/);
  return match ? pos + match[0].length : text.length;
}

function isHighSurrogate(text: string, index: number) {
  const code = text.charCodeAt(index);
  return code >= 0xD800 && code <= 0xDBFF;
}

function isLowSurrogate(text: string, index: number) {
  const code = text.charCodeAt(index);
  return code >= 0xDC00 && code <= 0xDFFF;
}

function visit(
  editor: HTMLElement,
  visitor: (el: Node) => 'stop' | undefined,
) {
  const queue: Node[] = [];
  if (editor.firstChild) queue.push(editor.firstChild);
  let el = queue.pop();
  while (el) {
    if (visitor(el) === 'stop') break;
    if (el.nextSibling) queue.push(el.nextSibling);
    if (el.firstChild) queue.push(el.firstChild);
    el = queue.pop();
  }
}

function findPadding(text: string): [string, number, number] {
  // Find beginning of previous line.
  let i = text.length - 1;
  while (i >= 0 && text[i] !== '\n') i--;
  i++;
  // Find padding of the line.
  let j = i;
  while (j < text.length && /[ \t]/.test(text[j])) j++;
  return [text.substring(i, j) || '', i, j];
}

export class CodeCrock extends EventTarget {
  options: Options;
  private controller = new AbortController();
  focus = false;
  composing = false;
  private compositionBefore?: string;
  private pendingNativeBefore?: string;
  private rawHighlight: (e: HTMLElement, pos?: Position) => void;

  /**
   * Optional hook, set by the NodeView. During IME composition the DOM is
   * not synced with external document changes, so the composition diff is
   * expressed in the text the block had at compositionstart. The hook maps
   * that diff (and its selection) through the intervening document changes
   * before it is dispatched. It receives the base text for diffing.
   */
  mapCompositionEdit?: (
    edit: CodeTransaction,
    base: string,
  ) => CodeTransaction;

  constructor(
    private editor: HTMLElement,
    private highlight: (e: HTMLElement, pos?: Position) => void,
    opt: Partial<Options> = {},
  ) {
    super();

    this.rawHighlight = highlight;
    this.highlight = debounce(highlight, 100);

    this.options = {
      tab: '\t',
      indentOn: /[({\[]$/,
      moveToNewLine: /^[)}\]]/,
      spellcheck: false,
      catchTab: true,
      preserveIdent: true,
      addClosing: true,
      window: globalWindow,
      autoclose: {
        open: '',
        close: '',
      },
      ...opt,
    };

    const window = this.options.window;
    const document = window.document;

    // Raw (non-debounced) selection sync, used for immediate forwarding of
    // navigation keys below; `this.onSelectionChange` is the 500ms debounced
    // variant used for the document `selectionchange` listener.
    const syncSelectionNow = this.onSelectionChange.bind(this);

    this.onSelectionChange = debounce(syncSelectionNow, 500);

    document.addEventListener(
      'selectionchange',
      this.onSelectionChange,
      { signal: this.controller.signal },
    );

    editor.style.outline = 'none';
    editor.style.overflowWrap = 'break-word';
    editor.style.overflowY = 'auto';
    editor.style.whiteSpace = 'pre-wrap';

    const matchFirefoxVersion = window.navigator.userAgent.match(
      /Firefox\/([0-9]+)\./,
    );
    const firefoxVersion = matchFirefoxVersion
      ? parseInt(matchFirefoxVersion[1])
      : 0;

    let isLegacy = false; // true if plaintext-only is not supported

    if (!opt.readOnly) {
      editor.setAttribute('contenteditable', 'plaintext-only');

      if (
        editor.contentEditable !== 'plaintext-only' || firefoxVersion >= 136
      ) {
        isLegacy = true;
      }

      if (isLegacy) editor.setAttribute('contenteditable', 'true');
      editor.setAttribute(
        'spellcheck',
        this.options.spellcheck ? 'true' : 'false',
      );
    }

    const getCaretOffset = (root: HTMLElement) => {
      const sel = this.getSelection();
      if (!sel || sel.rangeCount === 0) return 0;

      const range = sel.getRangeAt(0);
      const preRange = range.cloneRange();

      preRange.selectNodeContents(root);
      preRange.setEnd(range.endContainer, range.endOffset);

      return preRange.toString().length;
    };

    function getRowCol(root: HTMLElement) {
      const text = root.textContent;
      const offset = getCaretOffset(root);

      const before = text.slice(0, offset);
      const lines = before.split('\n');

      const row = lines.length - 1;
      const col = lines[lines.length - 1].length;

      const rows = text.split('\n');

      return {
        row,
        col,
        lastRow: rows.length - 1,
        lastCol: rows[rows.length - 1].length,
      };
    }

    const maybeEscape = (event: KeyboardEvent) => {
      const { row, col, lastRow, lastCol } = getRowCol(this.editor);

      switch (event.key) {
        case 'ArrowUp':
          if (row === 0) {
            this.dispatchEvent(new CustomEvent('blur-previous'));
            event.stopPropagation();
            event.preventDefault();
            return true;
          }
          break;
        case 'ArrowLeft':
          if (row === 0 && col === 0) {
            this.dispatchEvent(new CustomEvent('blur-previous'));
            event.stopPropagation();
            event.preventDefault();
            return true;
          }
          break;
        case 'ArrowDown':
          if (row >= lastRow) {
            this.dispatchEvent(new CustomEvent('blur-next'));
            event.stopPropagation();
            event.preventDefault();
            return true;
          }
          break;
        case 'ArrowRight':
          if (row >= lastRow && col >= lastCol) {
            this.dispatchEvent(new CustomEvent('blur-next'));
            event.stopPropagation();
            event.preventDefault();
            return true;
          }
          break;
      }

      return false;
    };

    this.editor.addEventListener('keydown', (event) => {
      if (event.defaultPrevented) return;
      // During IME composition the browser owns the DOM; keydown events
      // (e.g. Enter confirming a composition) must not be intercepted.
      if (event.isComposing || this.composing) return;

      const isSelectAll = (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === 'a';

      if (isSelectAll) {
        event.preventDefault();

        const range = document.createRange();
        range.selectNodeContents(editor);

        const selection = this.getSelection();
        if (selection) {
          selection.removeAllRanges();
          selection.addRange(range);
        }
      }

      switch (event.key) {
        case 'Enter':
          if (event.shiftKey) {
            const { row, col, lastRow, lastCol } = getRowCol(this.editor);

            if (row === 0 && col === 0) {
              this.dispatchEvent(new CustomEvent('prepend-empty-line'));
              event.stopPropagation();
              event.preventDefault();
            } else if (row >= lastRow) {
              this.dispatchEvent(new CustomEvent('append-empty-line'));
              event.stopPropagation();
              event.preventDefault();
            }
            return;
          }
          break;
        case 'ArrowUp':
        case 'ArrowLeft':
        case 'ArrowDown':
        case 'ArrowRight':
          if (maybeEscape(event)) {
            return;
          }
          break;
        case 'Backspace': {
          const { row, col } = getRowCol(this.editor);
          if (row === 0 && col === 0) {
            event.preventDefault();
            this.dispatchEvent(new CustomEvent('convert-to-paragraph'));
          }
          break;
        }
      }

      handleNewLine(event);

      if (this.options.catchTab) {
        handleTabCharacters(event);
      }
      if (this.options.addClosing) {
        handleSelfClosingCharacters(event);
      }
    }, { signal: this.controller.signal });

    this.editor.addEventListener('keyup', (event) => {
      if (event.defaultPrevented) return;
      if (event.isComposing) return;
      if (isNavKey(event)) syncSelectionNow();
    }, { signal: this.controller.signal });

    this.editor.addEventListener(
      'beforeinput',
      (event: InputEvent) => {
        if (this.composing) return;

        if (event.inputType.startsWith('insert')) {
          this.handleInsert(event);
        } else if (event.inputType.startsWith('delete')) {
          this.handleDelete(event);
        }
      },
      { signal: this.controller.signal },
    );

    this.editor.addEventListener(
      'input',
      (event: InputEvent) => {
        // Composition edits are reconciled as one diff on compositionend.
        if (this.composing || event.inputType === 'insertCompositionText') {
          return;
        }
        const before = this.pendingNativeBefore;
        this.pendingNativeBefore = undefined;
        if (before !== undefined) this.reconcileNativeEdit(before);
      },
      { signal: this.controller.signal },
    );

    this.editor.addEventListener('compositionstart', () => {
      this.composing = true;
      // Snapshot the text before the IME mutates the DOM natively;
      // compositionend diffs against it to sync ProseMirror.
      this.compositionBefore = this.toString();
    }, { signal: this.controller.signal });

    this.editor.addEventListener('compositionend', () => {
      this.composing = false;
      const before = this.compositionBefore;
      this.compositionBefore = undefined;
      if (before !== undefined) {
        this.reconcileNativeEdit(before, this.mapCompositionEdit);
      }
    }, { signal: this.controller.signal });

    this.editor.addEventListener('focus', (_event) => {
      this.focus = true;
    }, { signal: this.controller.signal });

    this.editor.addEventListener('blur', (_event) => {
      this.focus = false;
    }, { signal: this.controller.signal });

    this.editor.addEventListener('paste', (event) => {
      this.handlePaste(event);
    }, { signal: this.controller.signal });

    this.editor.addEventListener('cut', (event) => {
      this.handleCut(event);
    }, { signal: this.controller.signal });

    const beforeCursor = () => {
      const s = this.getSelection();
      if (!s) {
        return '';
      }
      const r0 = s.getRangeAt(0);
      const r = document.createRange();
      r.selectNodeContents(editor);
      r.setEnd(r0.startContainer, r0.startOffset);
      return r.toString();
    };

    const afterCursor = () => {
      const s = this.getSelection();
      if (!s) {
        return '';
      }
      const r0 = s.getRangeAt(0);
      const r = document.createRange();
      r.selectNodeContents(editor);
      r.setStart(r0.endContainer, r0.endOffset);
      return r.toString();
    };

    const handleNewLine = (event: KeyboardEvent) => {
      if (event.key !== 'Enter') return;

      const pos = this.save();
      if (!pos) return;

      const before = beforeCursor();
      const after = afterCursor();

      let [padding] = findPadding(before);
      let newLinePadding = padding;

      // If last symbol is "{" ident new line
      if (this.options.indentOn.test(before)) {
        newLinePadding += this.options.tab;
      }

      let text = '\n' + newLinePadding;

      // Place adjacent "}" on next line
      if (
        newLinePadding !== padding && this.options.moveToNewLine.test(after)
      ) {
        text += '\n' + padding;
      }

      event.preventDefault();
      event.stopPropagation();

      // The ProseMirror document is the source of truth: it applies the
      // change and syncs it back into the contenteditable (including the
      // caret position).
      const caret = Math.min(pos.start, pos.end) + text.length;
      this.dispatchEvent(
        new CodeReplaceEvent({
          type: 'replace',
          from: pos.start,
          to: pos.end,
          text,
          selection: { start: caret, end: caret },
        }),
      );
    };

    const handleSelfClosingCharacters = (event: KeyboardEvent) => {
      const open = this.options.autoclose.open;
      const close = this.options.autoclose.close;
      if (!open.includes(event.key)) return;

      event.preventDefault();

      const pos = this.save();
      if (!pos) return;

      const wrapText = pos.start == pos.end
        ? ''
        : (this.getSelection()?.toString() || '');
      const text = event.key + wrapText +
        (close[open.indexOf(event.key)] ?? '');

      this.dispatchEvent(
        new CodeReplaceEvent({
          type: 'replace',
          from: pos.start,
          to: pos.end,
          text,
          selection: { start: pos.start + 1, end: pos.start + 1 },
        }),
      );

      this.restore({ start: pos.start + 1, end: pos.start + 1 });
    };

    const handleTabCharacters = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;

      event.preventDefault();

      const pos = this.save();
      if (!pos) return;

      if (event.shiftKey) {
        const [padding, start] = findPadding(beforeCursor());
        if (padding.length > 0) {
          // Remove full length tab or just remaining padding
          const len = Math.min(this.options.tab.length, padding.length);
          const caret = Math.max(start, Math.min(pos.start, pos.end) - len);
          this.dispatchEvent(
            new CodeReplaceEvent({
              type: 'replace',
              from: start,
              to: start + len,
              text: '',
              selection: { start: caret, end: caret },
            }),
          );
        }
      } else {
        const caret = Math.min(pos.start, pos.end) + this.options.tab.length;
        this.dispatchEvent(
          new CodeReplaceEvent({
            type: 'replace',
            from: pos.start,
            to: pos.end,
            text: this.options.tab,
            selection: { start: caret, end: caret },
          }),
        );
      }
    };
  }

  handlePaste(event: ClipboardEvent) {
    if (event.defaultPrevented) return;
    event.preventDefault();
    const originalEvent = (event as any).originalEvent ?? event;
    const text = originalEvent.clipboardData.getData('text/plain').replace(
      /\r\n?/g,
      '\n',
    );
    const pos = this.save();

    if (pos) {
      const base = Math.min(pos.start, pos.end);
      const selection: Position = {
        start: base + text.length,
        end: base + text.length,
        dir: '<-',
      };
      this.dispatchEvent(
        new CodeReplaceEvent({
          type: 'replace',
          from: pos.start,
          to: pos.end,
          text,
          selection,
        }),
      );

      this.restore(selection);
    }
  }

  handleCut(event: ClipboardEvent) {
    const selection = this.getSelection();
    if (!selection) {
      return;
    }
    const pos = this.save();
    if (!pos) {
      return;
    }

    const originalEvent = (event as any).originalEvent ?? event;
    originalEvent.clipboardData.setData('text/plain', selection.toString());

    if (!event.cancelable) return false;

    event.preventDefault();

    const caret = Math.min(pos.start, pos.end);
    this.dispatchEvent(
      new CodeReplaceEvent({
        type: 'replace',
        from: pos.start,
        to: pos.end,
        text: '',
        selection: { start: caret, end: caret },
      }),
    );
  }

  handleInsert(event: InputEvent) {
    const { inputType, data } = event;

    // Native IME edits cannot be canceled; they are reconciled as a single
    // diff on compositionend instead of rewriting the DOM mid-composition.
    if (this.composing || inputType === 'insertCompositionText') {
      return false;
    }

    let pos = this.save();
    if (!pos) {
      return;
    }

    let text = '';

    switch (inputType) {
      case 'insertText':
        text = data ?? '';
        break;

      case 'insertReplacementText': { // eg. spell-check
        text = data ?? event.dataTransfer?.getData('text/plain') ?? '';
        const targetRange = event.getTargetRanges()[0];
        if (targetRange) {
          const target = this.posFromRange(targetRange);
          if (target) {
            pos = target;
          }
        }
        break;
      }

      case 'insertLineBreak':
      case 'insertParagraph':
        text = '\n';
        break;

      case 'insertFromPaste':
      case 'insertFromDrop':
        text = event.dataTransfer?.getData('text/plain') ?? '';
        break;

      default:
        // Unhandled insertion type: let it proceed natively and reconcile
        // the diff on `input`.
        this.pendingNativeBefore = this.toString();
        return true;
    }

    if (!event.cancelable) {
      // Cannot prevent the native insertion; snapshot and let the `input`
      // listener reconcile the DOM mutation into ProseMirror.
      this.pendingNativeBefore = this.toString();
      return true;
    }
    event.preventDefault();

    const caret = Math.min(pos.start, pos.end) + text.length;
    this.dispatchEvent(
      new CodeReplaceEvent({
        type: 'replace',
        from: pos.start,
        to: pos.end,
        text,
        selection: { start: caret, end: caret },
      }),
    );

    return true;
  }

  handleDelete(event: InputEvent) {
    const { inputType } = event;

    // Native IME deletion cannot be canceled; reconciled on compositionend.
    if (this.composing) {
      return false;
    }

    const pos = this.save();
    if (!pos) {
      return;
    }

    const targetRange = event.getTargetRanges()[0];
    const target = targetRange ? this.posFromRange(targetRange) : undefined;
    let start = target?.start ?? pos.start;
    let end = target?.end ?? pos.end;

    if (start === end) {
      switch (inputType) {
        case 'deleteContentBackward': {
          const text = this.editor.textContent;
          start = Math.max(0, start - 1);
          if (isLowSurrogate(text, start) && isHighSurrogate(text, start - 1)) {
            start--;
          }
          break;
        }

        case 'deleteContentForward': {
          const text = this.editor.textContent;
          end = Math.min(text.length, end + 1);
          if (isHighSurrogate(text, end - 1) && isLowSurrogate(text, end)) {
            end++;
          }
          break;
        }

        case 'deleteWordBackward':
          start = findPreviousWordBoundary(this.editor.textContent, start);
          break;

        case 'deleteWordForward':
          end = findNextWordBoundary(this.editor.textContent, end);
          break;

        case 'deleteHardLineBackward':
          start = this.editor.textContent.lastIndexOf('\n', start - 1) + 1;
          break;

        case 'deleteHardLineForward': {
          const newline = this.editor.textContent.indexOf('\n', end);
          end = newline === -1 ? this.editor.textContent.length : newline;
          break;
        }

        default:
          // Unhandled deletion type (e.g. deleteSoftLineBackward): let it
          // proceed natively and reconcile the diff on `input`.
          this.pendingNativeBefore = this.toString();
          return true;
      }
    }

    if (!event.cancelable) {
      // Cannot prevent the native deletion; snapshot and let the `input`
      // listener reconcile the DOM mutation into ProseMirror.
      this.pendingNativeBefore = this.toString();
      return true;
    }
    event.preventDefault();

    const caret = Math.min(start, end);
    this.dispatchEvent(
      new CodeReplaceEvent({
        type: 'replace',
        from: start,
        to: end,
        text: '',
        selection: { start: caret, end: caret },
      }),
    );

    return true;
  }

  private reconcileNativeEdit(
    before: string,
    mapEdit?: (edit: CodeTransaction, base: string) => CodeTransaction,
  ) {
    const after = this.toString();

    let start = 0;
    const max = Math.min(before.length, after.length);
    while (start < max && before[start] === after[start]) start++;

    let endBefore = before.length;
    let endAfter = after.length;
    while (
      endBefore > start && endAfter > start &&
      before[endBefore - 1] === after[endAfter - 1]
    ) {
      endBefore--;
      endAfter--;
    }

    const text = after.slice(start, endAfter);
    if (start === endBefore && text.length === 0) return;

    const edit: CodeTransaction = {
      type: 'replace',
      from: start,
      to: endBefore,
      text,
      selection: this.save(),
    };

    this.dispatchEvent(
      new CodeReplaceEvent(mapEdit ? mapEdit(edit, before) : edit),
    );
  }

  /**
   * Map a DOM range inside the editor to plain-text offsets, using the
   * same text-node traversal as `save()`.
   */
  private posFromRange(range: StaticRange): Position | undefined {
    const { startContainer, startOffset, endContainer, endOffset } = range;
    if (
      !this.editor.contains(startContainer) ||
      !this.editor.contains(endContainer)
    ) {
      return undefined;
    }

    const doc = this.editor.ownerDocument;
    const start = doc.createRange();
    start.selectNodeContents(this.editor);
    start.setEnd(startContainer, startOffset);

    const end = doc.createRange();
    end.selectNodeContents(this.editor);
    end.setEnd(endContainer, endOffset);

    const from = start.toString().length;
    const to = end.toString().length;

    return {
      start: Math.min(from, to),
      end: Math.max(from, to),
      dir: from <= to ? '->' : '<-',
    };
  }

  getSelection(): Selection | null {
    const root = this.editor.getRootNode();

    if (typeof (root as any).getSelection === 'function') {
      return (root as any).getSelection() as Selection;
    }

    const doc = root instanceof Document ? root : root.ownerDocument;

    return doc?.defaultView?.getSelection() ?? null;
  }

  private uneditable(node: Node): Element | undefined {
    while (node && node !== this.editor) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        const el = node as Element;
        if (el.getAttribute('contenteditable') == 'false') {
          return el;
        }
      }
      node = node.parentNode!;
    }
  }

  override toString() {
    return this.editor.textContent || '';
  }

  updateCode(code: string) {
    this.editor.textContent = code;
    this.rawHighlight(this.editor);
  }

  save(): Position | undefined {
    const s = this.getSelection();
    if (!s) return undefined;

    let { anchorNode, anchorOffset, focusNode, focusOffset } = s;
    if (!anchorNode) {
      return undefined;
    }
    if (!focusNode) {
      return undefined;
    }

    if (
      !this.editor.contains(anchorNode) ||
      !this.editor.contains(focusNode)
    ) {
      return undefined;
    }

    const pos: Position = { start: 0, end: 0, dir: undefined };

    const textContent = this.toString();
    // If the anchor and focus are the editor element, return either a full
    // highlight or a start/end cursor position depending on the selection
    if (anchorNode === this.editor && focusNode === this.editor) {
      pos.start = (anchorOffset > 0 && textContent) ? textContent.length : 0;
      pos.end = (focusOffset > 0 && textContent) ? textContent.length : 0;
      pos.dir = (focusOffset >= anchorOffset) ? '->' : '<-';
      return pos;
    }

    // Selection anchor and focus are expected to be text nodes,
    // so normalize them.
    if (anchorNode.nodeType === Node.ELEMENT_NODE) {
      const node = document.createTextNode('');
      anchorNode.insertBefore(node, anchorNode.childNodes[anchorOffset]);
      anchorNode = node;
      anchorOffset = 0;
    }
    if (focusNode.nodeType === Node.ELEMENT_NODE) {
      const node = document.createTextNode('');
      focusNode.insertBefore(node, focusNode.childNodes[focusOffset]);
      focusNode = node;
      focusOffset = 0;
    }

    visit(this.editor, (el) => {
      if (el === anchorNode && el === focusNode) {
        pos.start += anchorOffset;
        pos.end += focusOffset;
        pos.dir = anchorOffset <= focusOffset ? '->' : '<-';
        return 'stop';
      }

      if (el === anchorNode) {
        pos.start += anchorOffset;
        if (!pos.dir) {
          pos.dir = '->';
        } else {
          return 'stop';
        }
      } else if (el === focusNode) {
        pos.end += focusOffset;
        if (!pos.dir) {
          pos.dir = '<-';
        } else {
          return 'stop';
        }
      }

      if (el.nodeType === Node.TEXT_NODE) {
        if (pos.dir != '->') pos.start += el.nodeValue!.length;
        if (pos.dir != '<-') pos.end += el.nodeValue!.length;
      }
    });

    this.editor.normalize(); // collapse empty text nodes
    return pos;
  }

  restore(pos?: Position) {
    if (!pos) {
      return;
    }
    const s = this.getSelection();
    if (!s) {
      return;
    }

    let startNode: Node | undefined, startOffset = 0;
    let endNode: Node | undefined, endOffset = 0;

    if (!pos.dir) pos.dir = '->';
    if (pos.start < 0) pos.start = 0;
    if (pos.end < 0) pos.end = 0;

    // Flip start and end if the direction reversed
    if (pos.dir == '<-') {
      const { start, end } = pos;
      pos.start = end;
      pos.end = start;
    }

    let current = 0;

    visit(this.editor, (el) => {
      if (el.nodeType !== Node.TEXT_NODE) return;

      const len = (el.nodeValue || '').length;
      if (current + len >= pos.start) {
        if (!startNode) {
          startNode = el;
          startOffset = pos.start - current;
        }
        if (current + len >= pos.end) {
          endNode = el;
          endOffset = pos.end - current;
          return 'stop';
        }
      }
      current += len;
    });

    if (!startNode) {
      startNode = this.editor;
      startOffset = this.editor.childNodes.length;
    }
    if (!endNode) {
      endNode = this.editor;
      endOffset = this.editor.childNodes.length;
    }

    // Flip back the selection
    if (pos.dir == '<-') {
      [startNode, startOffset, endNode, endOffset] = [
        endNode,
        endOffset,
        startNode,
        startOffset,
      ];
    }

    {
      // If nodes not editable, create a text node.
      const startEl = this.uneditable(startNode);
      if (startEl) {
        const node = document.createTextNode('');
        startEl.parentNode?.insertBefore(node, startEl);
        startNode = node;
        startOffset = 0;
      }
      const endEl = this.uneditable(endNode);
      if (endEl) {
        const node = document.createTextNode('');
        endEl.parentNode?.insertBefore(node, endEl);
        endNode = node;
        endOffset = 0;
      }
    }

    s.setBaseAndExtent(startNode, startOffset, endNode, endOffset);
    this.editor.normalize(); // collapse empty text nodes
  }

  forceHighlight() {
    this.highlight(this.editor);
  }

  private onSelectionChange() {
    if (!this.focus) return;
    const selection = this.save();
    this.dispatchEvent(
      new CustomEvent('selectionchange', { detail: selection }),
    );
  }

  destroy() {
    this.controller.abort();
  }
}
