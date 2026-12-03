import { expect, type Page, test } from '@playwright/test';

import { caretRowCol } from './editor.ts';

// Regression tests for NodeViewCodeCrock.update() + CodeCrock composition
// reconciliation (packages/extension-codecrock/src/CodeCrock.ts).

/** Text content of the first code_block in the ProseMirror document. */
const getDocText = (page: Page) =>
  page.evaluate(() => {
    const editor = (document.querySelector('.kb-component') as any).editor;
    let text: string | undefined;
    editor.state.doc.descendants((node: any) => {
      if (text === undefined && node.type.name === 'code_block') {
        text = node.textContent;
      }
      return true;
    });
    return text ?? '';
  });

/** Text content of the first CodeCrock DOM element. */
const getDomText = (page: Page) =>
  page.evaluate(() => {
    const el = document.querySelector('.codecrock[contenteditable]');
    return el?.textContent ?? '';
  });

/** Content range [start, end) of the first code_block. */
const getFirstCodeBlockRange = (page: Page) =>
  page.evaluate(() => {
    const editor = (document.querySelector('.kb-component') as any).editor;
    let codeStart = -1;
    let codeEnd = -1;
    editor.state.doc.descendants((node: any, pos: number) => {
      if (codeStart < 0 && node.type.name === 'code_block') {
        codeStart = pos + 1;
        codeEnd = pos + node.nodeSize - 1;
      }
      return true;
    });
    if (codeStart < 0) throw new Error('no code_block found');
    return { codeStart, codeEnd };
  });

/** Replace the content of the first code_block with `text`. */
const replaceFirstCodeBlock = async (page: Page, text: string) => {
  const { codeStart, codeEnd } = await getFirstCodeBlockRange(page);
  await page.evaluate(
    ({ codeStart, codeEnd, text }) => {
      const editor = (document.querySelector('.kb-component') as any).editor;
      const tr = editor.state.tr.replaceWith(
        codeStart,
        codeEnd,
        editor.state.schema.text(text),
      );
      editor.view.dispatch(tr);
    },
    { codeStart, codeEnd, text },
  );
};

test.describe('CodeCrock composition with external document change', () => {
  test('compositionend diff must be mapped through an external clear of the block', async ({ page }) => {
    await page.goto('/examples-frame/browser-lsp/');
    const editor = page.locator('.kb-editor');
    await expect(editor).toContainText('Javascript lsp test');
    // Let the initial workspace snapshot and LSP diagnostics settle.
    await expect(page.locator('.kb-lsp__error')).toHaveCount(1, {
      timeout: 15_000,
    });

    const codeBlock = page.locator('.codecrock[contenteditable]').first();

    // Start from a known block content and focus it.
    await replaceFirstCodeBlock(page, 'abc');
    await expect
      .poll(() => getDocText(page), { timeout: 5_000 })
      .toBe('abc');
    await codeBlock.click({ position: { x: 1, y: 1 } });
    expect(await caretRowCol(page)).toEqual([0, 0]);
    await page.keyboard.press('End');
    await expect
      .poll(() => getDomText(page), { timeout: 5_000 })
      .toBe('abc');

    // Simulate an IME composition the way the browser drives it:
    // compositionstart -> native DOM mutation -> compositionend. In between,
    // an external transaction clears the block (the update() composing
    // branch accepts it without touching the DOM).
    const { codeStart, codeEnd } = await getFirstCodeBlockRange(page);
    await page.evaluate(
      ({ codeStart, codeEnd }) => {
        const el = document.querySelector('.codecrock[contenteditable]')!;
        el.dispatchEvent(new CompositionEvent('compositionstart'));
        // The IME inserts its text natively; the DOM is now "abcX".
        el.textContent = 'abcX';
        // External change (collaborator / programmatic): clear the block.
        const editor = (document.querySelector('.kb-component') as any).editor;
        editor.view.dispatch(editor.state.tr.delete(codeStart, codeEnd));
        el.dispatchEvent(new CompositionEvent('compositionend'));
      },
      { codeStart, codeEnd },
    );

    // The composed "X" must be applied at offset 0 of the now-empty block —
    // not at the stale offset 3, which throws or spills into the next node.
    await expect
      .poll(() => getDocText(page), { timeout: 5_000 })
      .toBe('X');
    await expect
      .poll(() => getDomText(page), { timeout: 5_000 })
      .toBe('X');

    // The block must still be usable afterwards. (The synthetic composition
    // leaves no DOM selection to restore, so move the caret to the end.)
    await page.keyboard.press('End');
    await page.keyboard.type('Y');
    await expect
      .poll(() => getDocText(page), { timeout: 5_000 })
      .toBe('XY');
  });
});

test.describe('CodeCrock composition review claims', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/examples-frame/browser-lsp/');
    await expect(page.locator('.kb-editor')).toContainText(
      'Javascript lsp test',
    );
    await expect(page.locator('.kb-lsp__error')).toHaveCount(1, {
      timeout: 15_000,
    });

    const codeBlock = page.locator('.codecrock[contenteditable]').first();
    await replaceFirstCodeBlock(page, 'abc');
    await expect
      .poll(() => getDocText(page), { timeout: 5_000 })
      .toBe('abc');
    await codeBlock.click({ position: { x: 1, y: 1 } });
    expect(await caretRowCol(page)).toEqual([0, 0]);
    await page.keyboard.press('End');
    await expect
      .poll(() => getDomText(page), { timeout: 5_000 })
      .toBe('abc');
  });

  test('disjoint external edits in ONE transaction keep the composition point aligned', async ({ page }) => {
    const { codeStart, codeEnd } = await getFirstCodeBlockRange(page);
    await page.evaluate(
      ({ codeStart, codeEnd }) => {
        const el = document.querySelector('.codecrock[contenteditable]')!;
        el.dispatchEvent(new CompositionEvent('compositionstart'));
        // The IME composes '漢' between 'a' and 'b', natively.
        el.textContent = 'a漢bc';
        // ONE transaction with TWO disjoint edits: prepend 'c', append 'X'.
        const editor = (document.querySelector('.kb-component') as any).editor;
        const tr = editor.state.tr;
        tr.insert(codeStart, editor.state.schema.text('c'));
        // Shifted by the prepended 'c'.
        tr.insert(codeEnd + 1, editor.state.schema.text('X'));
        editor.view.dispatch(tr);
        el.dispatchEvent(new CompositionEvent('compositionend'));
      },
      { codeStart, codeEnd },
    );

    // The composition point (base offset 1) was not touched by the external
    // edits, so it must stay between 'a' and 'b': "ca漢bcX".
    await expect
      .poll(() => getDocText(page), { timeout: 5_000 })
      .toBe('ca漢bcX');
    await expect
      .poll(() => getDomText(page), { timeout: 5_000 })
      .toBe('ca漢bcX');
  });

  test('external clear already applied by the composition is recorded and maps the deletion', async ({ page }) => {
    const { codeStart, codeEnd } = await getFirstCodeBlockRange(page);
    await page.evaluate(
      ({ codeStart, codeEnd }) => {
        const el = document.querySelector('.codecrock[contenteditable]')!;
        el.dispatchEvent(new CompositionEvent('compositionstart'));
        // The IME deletes all block text natively (e.g. replacing a
        // select-all with an empty conversion).
        el.textContent = '';
        // External change: clear the same text while composing.
        const editor = (document.querySelector('.kb-component') as any).editor;
        editor.view.dispatch(editor.state.tr.delete(codeStart, codeEnd));
        el.dispatchEvent(new CompositionEvent('compositionend'));
      },
      { codeStart, codeEnd },
    );

    // The compositionend diff is delete [0, 3) of "abc". The external clear
    // already emptied the block, so the mapped deletion must be a no-op:
    // the block stays empty and the content AFTER the block must survive.
    await expect
      .poll(() => getDocText(page), { timeout: 5_000 })
      .toBe('');
    await expect
      .poll(() => getDomText(page), { timeout: 5_000 })
      .toBe('');
    // The heading following the block must survive the compositionend
    // deletion (unmapped it deletes [0, 3) past the empty block).
    const docText = await page.evaluate(() =>
      (document.querySelector('.kb-component') as any).editor.state.doc
        .textContent
    );
    expect(docText).toContain('JSON lsp test');
  });

  test('mappings queued by a text-less composition do not shift the next composition', async ({ page }) => {
    // Composition #1: an external edit is recorded, but the composition
    // ends without changing the DOM, so nothing consumes the recording.
    const { codeStart } = await getFirstCodeBlockRange(page);
    await page.evaluate(
      ({ codeStart }) => {
        const el = document.querySelector('.codecrock[contenteditable]')!;
        el.dispatchEvent(new CompositionEvent('compositionstart'));
        // External change while composing: insert 'Z' after 'a'.
        const editor = (document.querySelector('.kb-component') as any).editor;
        editor.view.dispatch(
          editor.state.tr.insert(
            codeStart + 1,
            editor.state.schema.text('Z'),
          ),
        );
        // The composition ends with the DOM text unchanged ("abc"):
        // no diff is dispatched, the recorded mapping stays queued.
        el.dispatchEvent(new CompositionEvent('compositionend'));
      },
      { codeStart },
    );

    // Resynchronize the DOM outside any composition: prepend 'W'.
    const range = await getFirstCodeBlockRange(page);
    await page.evaluate(
      ({ codeStart }) => {
        const editor = (document.querySelector('.kb-component') as any).editor;
        editor.view.dispatch(
          editor.state.tr.insert(
            codeStart,
            editor.state.schema.text('W'),
          ),
        );
      },
      { codeStart: range.codeStart },
    );
    await expect
      .poll(() => getDomText(page), { timeout: 5_000 })
      .toBe('WaZbc');

    // Composition #2: compose 'X' between 'a' and 'Z' (offset 2).
    await page.evaluate(() => {
      const el = document.querySelector('.codecrock[contenteditable]')!;
      el.dispatchEvent(new CompositionEvent('compositionstart'));
      el.textContent = 'WaXZbc';
      el.dispatchEvent(new CompositionEvent('compositionend'));
    });

    // The queued mapping of composition #1 ("abc" -> "aZbc") is stale: the
    // composition point 2 is untouched by it and must stay at 2.
    // Through the stale hunk it maps to 3 and produces "WaZXbc".
    await expect
      .poll(() => getDocText(page), { timeout: 5_000 })
      .toBe('WaXZbc');
    await expect
      .poll(() => getDomText(page), { timeout: 5_000 })
      .toBe('WaXZbc');
  });

  test('repeated lines: external line deletion keeps the composition point inside the surviving line', async ({ page }) => {
    await replaceFirstCodeBlock(page, 'foo\nfoo\n');
    await expect
      .poll(() => getDocText(page), { timeout: 5_000 })
      .toBe('foo\nfoo\n');
    await expect
      .poll(() => getDomText(page), { timeout: 5_000 })
      .toBe('foo\nfoo\n');

    const { codeStart } = await getFirstCodeBlockRange(page);
    await page.evaluate(
      ({ codeStart }) => {
        const el = document.querySelector('.codecrock[contenteditable]')!;
        el.dispatchEvent(new CompositionEvent('compositionstart'));
        // External change while composing: delete the FIRST line
        // ("foo\n", base offsets [0, 4)). The second line survives.
        const editor = (document.querySelector('.kb-component') as any).editor;
        editor.view.dispatch(
          editor.state.tr.delete(codeStart, codeStart + 4),
        );
        // The IME composes '漢' natively between the 'f' and 'oo' of the
        // SECOND line (base offset 5).
        el.textContent = 'foo\nf漢oo\n';
        el.dispatchEvent(new CompositionEvent('compositionend'));
      },
      { codeStart },
    );

    // The first line was deleted, the second survives: the composed '漢'
    // must stay between its 'f' and 'oo'.
    await expect
      .poll(() => getDocText(page), { timeout: 5_000 })
      .toBe('f漢oo\n');
    await expect
      .poll(() => getDomText(page), { timeout: 5_000 })
      .toBe('f漢oo\n');
  });
});
