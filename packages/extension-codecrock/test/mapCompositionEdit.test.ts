import { assertEquals } from '@std/assert';
import { Mapping, StepMap } from 'prosemirror-transform';

import { mapCompositionEditThrough, type OffsetMapper } from '../src/utils.ts';
import { CodeTransaction } from '../src/CodeCrock.ts';

function mapperFromEdits(
  edits: readonly (readonly [number, number, string])[],
): OffsetMapper {
  const mapping = new Mapping();
  for (const [from, oldLen, text] of edits) {
    mapping.appendMap(new StepMap([from, oldLen, text.length]));
  }
  return (p) => mapping.map(p, -1);
}

function mapCompositionEdit(
  edit: CodeTransaction,
  ...mappers: OffsetMapper[]
): CodeTransaction {
  return mapCompositionEditThrough(edit, mappers);
}

// Unit tests for mapping composition diffs through external changes via
// ProseMirror position mappings (see NodeViewCodeCrock).

Deno.test('no external change: edit passes through unchanged', () => {
  const edit = {
    type: 'replace' as const,
    from: 3,
    to: 3,
    text: 'X',
    selection: { start: 4, end: 4 },
  };
  assertEquals(mapCompositionEdit(edit), edit);
});

Deno.test('composing after "abc" while external txn clears the block', () => {
  // User composes 'X' after "abc" (DOM: "abcX"), then an external
  // transaction empties the block (delete [0, 3)). Unmapped, the insertion
  // lands at offset 3 of an empty node and throws / spills into the next
  // node.
  const edit = {
    type: 'replace' as const,
    from: 3,
    to: 3,
    text: 'X',
    selection: { start: 4, end: 4 },
  };
  const mapped = mapCompositionEdit(edit, mapperFromEdits([[0, 3, '']]));
  assertEquals(mapped.from, 0);
  assertEquals(mapped.to, 0);
  assertEquals(mapped.text, 'X');
  // Caret must end up after the composed text, not before it.
  assertEquals(mapped.selection, { start: 1, end: 1 });
});

Deno.test('external edit before the composition point shifts the diff', () => {
  // Composing 'X' at offset 5 of "hello world"; externally "hello" is
  // replaced by "hi" (delta -3). Insertion point 5 -> 2.
  const edit = {
    type: 'replace' as const,
    from: 5,
    to: 5,
    text: 'X',
    selection: { start: 6, end: 6 },
  };
  const mapped = mapCompositionEdit(edit, mapperFromEdits([[0, 5, 'hi']]));
  assertEquals(mapped.from, 2);
  assertEquals(mapped.to, 2);
  assertEquals(mapped.selection, { start: 3, end: 3 });
});

Deno.test('composition deletion overlapping externally deleted text', () => {
  // Composition deleted offsets 1..3 ("bc" of "abcd"); externally the whole
  // block was replaced by "z". The deletion collapses into the replacement.
  const edit = {
    type: 'replace' as const,
    from: 1,
    to: 3,
    text: '',
    selection: { start: 1, end: 1 },
  };
  const mapped = mapCompositionEdit(edit, mapperFromEdits([[0, 4, 'z']]));
  assertEquals(mapped.from, 0);
  assertEquals(mapped.to, 0);
  assertEquals(mapped.text, '');
  assertEquals(mapped.selection, { start: 0, end: 0 });
});

Deno.test('composed replacement range shrunk by overlapping external deletion', () => {
  // Composing '字' over "abcd" [0,4); externally "abc" was deleted, so the
  // mapped replacement range is [0,1) of "d" instead of [0,4). The caret
  // after the composed text must land at 1, not be shifted by the original
  // composition delta (-3), which produced -2 and made TextSelection.create
  // throw "Position out of range" on the next selection sync.
  const edit = {
    type: 'replace' as const,
    from: 0,
    to: 4,
    text: '字',
    selection: { start: 1, end: 1 },
  };
  const mapped = mapCompositionEdit(edit, mapperFromEdits([[0, 3, '']]));
  assertEquals(mapped.from, 0);
  assertEquals(mapped.to, 1);
  assertEquals(mapped.text, '字');
  assertEquals(mapped.selection, { start: 1, end: 1 });
});

Deno.test('composition point inside unchanged core survives disjoint external edits', () => {
  // Base "abc"; an external transaction prepends 'X' and appends 'Y'
  // -> "XabcY". Composing '漢' between 'a' and 'b' (base offset 1, which
  // the external edits did not touch) must land at docText offset 2 and
  // produce "Xa漢bcY".
  const edit = {
    type: 'replace' as const,
    from: 1,
    to: 1,
    text: '漢',
    selection: { start: 2, end: 2 },
  };
  // One transaction, two disjoint edits (step 2 in post-step-1 coords).
  const mapped = mapCompositionEdit(
    edit,
    mapperFromEdits([[0, 0, 'X'], [4, 0, 'Y']]),
  );
  assertEquals(mapped.from, 2);
  assertEquals(mapped.to, 2);
  assertEquals(mapped.text, '漢');
  assertEquals(mapped.selection, { start: 3, end: 3 });
  const applied = 'XabcY'.slice(0, mapped.from) + mapped.text +
    'XabcY'.slice(mapped.to);
  assertEquals(applied, 'Xa漢bcY');
});

Deno.test('composition point between two external deletions stays in place', () => {
  // Base "aXbcYd"; externally 'X' and 'Y' were deleted -> "abcd".
  // Composing '漢' between 'X' and 'b' (base offset 2, in the unchanged
  // core "bc") must land at docText offset 1 and produce "a漢bcd".
  const edit = {
    type: 'replace' as const,
    from: 2,
    to: 2,
    text: '漢',
    selection: { start: 3, end: 3 },
  };
  // Step 2 ('Y' at base 4) is at offset 3 in post-step-1 coords.
  const mapped = mapCompositionEdit(
    edit,
    mapperFromEdits([[1, 1, ''], [3, 1, '']]),
  );
  assertEquals(mapped.from, 1);
  assertEquals(mapped.to, 1);
  assertEquals(mapped.selection, { start: 2, end: 2 });
  const applied = 'abcd'.slice(0, mapped.from) + mapped.text +
    'abcd'.slice(mapped.to);
  assertEquals(applied, 'a漢bcd');
});

Deno.test('inserted text reusing base chars keeps the composition aligned', () => {
  // Base "abc"; an external transaction prepends 'c' and appends 'X'
  // -> "cabcX". Composing '漢' between 'a' and 'b' (base offset 1, which the
  // external edits did not touch) must land at docText offset 2 and
  // produce "ca漢bcX". Position mappings know the prepended 'c' was
  // inserted at 0 — a text diff cannot tell it apart from the base 'c'.
  const edit = {
    type: 'replace' as const,
    from: 1,
    to: 1,
    text: '漢',
    selection: { start: 2, end: 2 },
  };
  const mapped = mapCompositionEdit(
    edit,
    mapperFromEdits([[0, 0, 'c'], [4, 0, 'X']]),
  );
  assertEquals(mapped.from, 2);
  assertEquals(mapped.to, 2);
  assertEquals(mapped.text, '漢');
  assertEquals(mapped.selection, { start: 3, end: 3 });
  const applied = 'cabcX'.slice(0, mapped.from) + mapped.text +
    'cabcX'.slice(mapped.to);
  assertEquals(applied, 'ca漢bcX');
});

Deno.test('per-transaction mappers keep the composition aligned across updates', () => {
  // Same scenario, but observed as production does: one mapper per
  // external transaction, the composition diff folded through them.
  const edit = {
    type: 'replace' as const,
    from: 1,
    to: 1,
    text: '漢',
    selection: { start: 2, end: 2 },
  };
  const mapped = mapCompositionEditThrough(edit, [
    // 'abc' -> 'cabc'
    mapperFromEdits([[0, 0, 'c']]),
    // 'cabc' -> 'cabcX'
    mapperFromEdits([[4, 0, 'X']]),
  ]);
  assertEquals(mapped.from, 2);
  assertEquals(mapped.to, 2);
  assertEquals(mapped.text, '漢');
  assertEquals(mapped.selection, { start: 3, end: 3 });
  const applied = 'cabcX'.slice(0, mapped.from) + mapped.text +
    'cabcX'.slice(mapped.to);
  assertEquals(applied, 'ca漢bcX');
});

Deno.test('external append after the composition point', () => {
  // Composing 'X' at the end of "abc"; externally "Z" was appended.
  const edit = {
    type: 'replace' as const,
    from: 3,
    to: 3,
    text: 'X',
    selection: { start: 4, end: 4 },
  };
  const mapped = mapCompositionEdit(edit, mapperFromEdits([[3, 0, 'Z']]));
  // At the shared boundary the composition point wins (assoc-left), so the
  // composed 'X' lands before the externally appended 'Z'.
  assertEquals(mapped.from, 3);
  assertEquals(mapped.to, 3);
  assertEquals(mapped.selection, { start: 4, end: 4 });
});

Deno.test('repeated lines: external deletion of the first line maps the composition point into the surviving second line', () => {
  // Base "foo\nfoo\n"; an external transaction deletes the FIRST line
  // ([0, 4)). Composing '漢' between the 'f' and 'oo' of the SECOND line
  // (base offset 5) must land at docText offset 1 and produce "f漢oo\n".
  const edit = {
    type: 'replace' as const,
    from: 5,
    to: 5,
    text: '漢',
    selection: { start: 6, end: 6 },
  };
  const mapped = mapCompositionEdit(edit, mapperFromEdits([[0, 4, '']]));
  assertEquals(mapped.from, 1);
  assertEquals(mapped.to, 1);
  assertEquals(mapped.text, '漢');
  assertEquals(mapped.selection, { start: 2, end: 2 });
  const applied = 'foo\n'.slice(0, mapped.from) + mapped.text +
    'foo\n'.slice(mapped.to);
  assertEquals(applied, 'f漢oo\n');
});
