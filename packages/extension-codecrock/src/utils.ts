import { Node } from 'prosemirror-model';
import { TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';

import { CodeContentMapper } from '@kerebron/workspace/CodeContentMapper';

import { CodeCrock, CodeTransaction, Position } from './CodeCrock.ts';
import { CodeNodeView } from './ui.ts';

export function computeChange(oldVal: string, newVal: string) {
  if (oldVal === newVal) return null;
  let start = 0;
  let oldEnd = oldVal.length;
  let newEnd = newVal.length;
  while (
    start < oldEnd &&
    oldVal.charCodeAt(start) === newVal.charCodeAt(start)
  ) {
    start += 1;
  }
  while (
    oldEnd > start &&
    newEnd > start &&
    oldVal.charCodeAt(oldEnd - 1) === newVal.charCodeAt(newEnd - 1)
  ) {
    oldEnd -= 1;
    newEnd -= 1;
  }
  return { from: start, to: oldEnd, text: newVal.slice(start, newEnd) };
}

export const forwardSelection = (
  codeCrock: CodeCrock,
  pmView: EditorView,
  getPos: () => number | undefined,
  codeNode: Node,
) => {
  const codeCrockPos = codeCrock.save();
  if (!codeCrockPos) {
    return;
  }
  const selection = asProseMirrorSelection(
    pmView.state.doc,
    codeCrockPos,
    getPos,
    codeNode,
  );
  if (!selection.eq(pmView.state.selection)) {
    pmView.dispatch(pmView.state.tr.setSelection(selection));
  }
};

const asProseMirrorSelection = (
  pmDoc: Node,
  pos: Position,
  getPos: () => number | undefined,
  codeNode: Node,
) => {
  const offset = (typeof getPos === 'function' ? getPos() || 0 : 0) + 1;
  // Clamp the forwarded caret into the synced code node content,
  // otherwise TextSelection.create throws "Position x out of range" when typing fast.
  const end = Math.min(
    offset + codeNode.textContent.length,
    pmDoc.content.size,
  );
  const anchor = Math.min(pos.start + offset, end);
  const head = Math.min(pos.end + offset, end);
  if (pos.dir === '<-') {
    return TextSelection.create(pmDoc, anchor, head);
  }
  return TextSelection.create(pmDoc, head, anchor);
};

/**
 * Maps a block-text offset (relative to the code block content) from
 * before one external transaction to after it, built from the
 * transaction's own ProseMirror position mapping (see
 * NodeViewCodeCrock). Offsets that end up outside the block after the
 * transaction are clamped into it.
 *
 * A position mapping cannot be reconstructed from old/new text alone:
 * with repeated text ("foo\nfoo\n" → "foo\n") a text diff cannot tell
 * which of the identical spans was deleted and maps composition edits
 * into the wrong copy.
 */
export type OffsetMapper = (offset: number) => number;

/**
 * Map a composition diff (and its selection), expressed in the text the
 * block had when composition started, through the mappers of the external
 * transactions that happened meanwhile, so it applies cleanly to the
 * current document text.
 *
 * The mappers are given as a chronological list, one per external
 * transaction, each mapping block offsets from before that transaction to
 * after it. Chaining the mappings transaction by transaction keeps a
 * composition point inside text the external edits did not touch where it
 * was.
 *
 * Returns the original edit unchanged when nothing external changed.
 */
export function mapCompositionEditThrough(
  edit: CodeTransaction,
  externalMappers: readonly OffsetMapper[],
): CodeTransaction {
  let mapped = edit;
  for (const mapper of externalMappers) {
    mapped = mapEditThrough(mapped, mapper);
  }
  return mapped;
}

function mapEditThrough(
  edit: CodeTransaction,
  mapper: OffsetMapper,
): CodeTransaction {
  const from = mapper(edit.from);
  const to = mapper(edit.to);
  const inserted = edit.text.length;
  const compDelta = inserted - (edit.to - edit.from);
  const mappedCompDelta = inserted - (to - from);

  // Map a post-composition offset (edit applied to the pre-mapper text) to
  // coordinates in the final text (mapped text with the mapped edit).
  const mapAfterToFinal = (p: number) => {
    if (p < edit.from) return mapper(p);
    if (p <= edit.from + inserted) {
      return from + (p - edit.from);
    }
    return mapper(p - compDelta) + mappedCompDelta;
  };

  const selection = edit.selection
    ? {
      ...edit.selection,
      start: mapAfterToFinal(edit.selection.start),
      end: mapAfterToFinal(edit.selection.end),
    }
    : undefined;

  return { type: 'replace', from, to, text: edit.text, selection };
}

export function applyChangeOverPos(
  pos: Position | undefined,
  change: { from: number; to: number; text: string },
): Position | undefined {
  if (!pos) {
    return pos;
  }

  const lenGrowth = change.text.length - (change.to - change.from);
  if (!lenGrowth) {
    return pos;
  }

  pos = { ...pos };

  if (change.to <= pos.start) {
    pos.start += lenGrowth;
  }
  if (change.to <= pos.end) {
    pos.end += lenGrowth;
  }

  return pos;
}

export function replaceExt(uri: string, lang: string) {
  switch (lang) {
    case 'markdown':
      lang = 'md';
      break;
    case 'mermaid':
      lang = 'mmd';
      break;
    case 'javascript':
      lang = 'js';
      break;
    case 'typescript':
      lang = 'ts';
      break;
  }

  const parts = uri.split('.');
  parts.pop();
  parts.push(lang);
  return parts.join('.');
}

export interface SnapshotCtx {
  version: number;
  text: string;
  materialized?: CodeContentMapper;
}

export function performSnapshot(nodeView: CodeNodeView, codeCrock: CodeCrock) {
  const version = nodeView.editor.version;
  const ctx: SnapshotCtx = {
    version,
    text: codeCrock.toString(),
    materialized: undefined,
  };
  const getContentMapper = async () => {
    if (ctx.materialized) {
      return ctx.materialized;
    }
    ctx.materialized = CodeContentMapper.create(ctx.text);
    return ctx.materialized;
  };

  return { version, getContentMapper };
}
