import { expect, test } from '@playwright/test';

// Regression test for CodeCrock.restore()
// (packages/extension-codecrock/src/CodeCrock.ts).
//
// Bug history: restore() resolved positions with a strict '>' comparison,
// so a caret position equal to the full text length (right after a
// trailing '\n' inserted by Enter at the end of the block) matched no text
// node. The fallback put the selection on the editor element itself
// (clientRectCount === 0), leaving the caret without a rendered position:
// the user was "not in the new line" and had to press Enter twice.
test.describe('CodeCrock Enter at end of code block', () => {
  test('single Enter at end of block moves caret to the new line', async ({ page }) => {
    await page.goto('/examples-frame/browser-lsp/');
    const editor = page.locator('.kb-editor');
    await expect(editor).toContainText('Javascript lsp test');
    // Let the initial workspace snapshot and LSP diagnostics settle.
    await expect(page.locator('.kb-lsp__error')).toHaveCount(1, {
      timeout: 15_000,
    });

    const codeBlock = page.locator('.codecrock[contenteditable]').first();

    const getDocText = () =>
      page.evaluate(() => {
        const editor = (document.querySelector('.kb-component') as any)
          .editor;
        let text: string | undefined;
        editor.state.doc.descendants((node: any) => {
          if (text === undefined && node.type.name === 'code_block') {
            text = node.textContent;
          }
          return true;
        });
        return text ?? '';
      });

    // Caret state of the focused contenteditable: text before the caret,
    // whether the selection resolved to a text node with a rendered rect,
    // and the visual row of the caret in line-heights.
    const getCaretState = () =>
      page.evaluate(() => {
        const el = document.querySelector('.codecrock[contenteditable]')!;
        const sel = el.getRootNode().getSelection()!;
        const range = sel.getRangeAt(0).cloneRange();
        const before = document.createRange();
        before.selectNodeContents(el);
        before.setEnd(range.startContainer, range.startOffset);
        const rect = range.getClientRects()[0];
        const elRect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        const lineHeight = parseFloat(style.lineHeight) || 1;
        return {
          focused: document.activeElement === el,
          inTextNode: range.startContainer.nodeType === Node.TEXT_NODE,
          hasRect: range.getClientRects().length > 0,
          textBeforeCaret: before.toString(),
          caretRow: rect ? (rect.top - elRect.top) / lineHeight : null,
        };
      });

    // Move to the end of the block like a user (Control+End is not
    // handled — separate issue), then type to the end of the last line.
    await codeBlock.click();
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('End');
    await page.keyboard.type('tail');
    await expect
      .poll(() => getDocText(), { timeout: 5_000 })
      .toContain('tail');

    // ONE Enter must be enough.
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);

    // The newline must be in the document and in the DOM.
    await expect
      .poll(() => getDocText(), { timeout: 5_000 })
      .toMatch(/tail\n$/);

    const caret = await getCaretState();
    expect(caret.focused).toBe(true);
    // The old bug: selection fell back to the editor element (no text
    // node) — the caret was not in the new line.
    expect(caret.inTextNode).toBe(true);
    expect(caret.textBeforeCaret.endsWith('\n')).toBe(true);

    // Typing must land on the new line.
    await page.keyboard.type('x');
    await expect
      .poll(() => getDocText(), { timeout: 5_000 })
      .toMatch(/tail\nx$/);

    // The caret must render on the last (new) line, below the typed one.
    const caretAfterType = await getCaretState();
    expect(caretAfterType.hasRect).toBe(true);
    expect(caretAfterType.caretRow).not.toBeNull();
    expect(caretAfterType.caretRow!).toBeGreaterThan(2.5);
  });

  // Ctrl+A; Delete; type text; Enter — the caret must end up on the
  // new line. Select-all + delete empties the block first, so the
  // restore() path runs from an empty-DOM state.
  test('Enter after select-all, delete and retyping moves caret to the new line', async ({ page }) => {
    await page.goto('/examples-frame/browser-lsp/');
    const editor = page.locator('.kb-editor');
    await expect(editor).toContainText('Javascript lsp test');
    await expect(page.locator('.kb-lsp__error')).toHaveCount(1, {
      timeout: 15_000,
    });

    const codeBlock = page.locator('.codecrock[contenteditable]').first();

    const getDocText = () =>
      page.evaluate(() => {
        const editor = (document.querySelector('.kb-component') as any)
          .editor;
        let text: string | undefined;
        editor.state.doc.descendants((node: any) => {
          if (text === undefined && node.type.name === 'code_block') {
            text = node.textContent;
          }
          return true;
        });
        return text ?? '';
      });

    const getLineNumberText = () =>
      page.evaluate(() =>
        // innerText setter turns '\n' into <br>, so read innerText back
        document.querySelector('.codecrock-linenumber')?.innerText ?? ''
      );

    const getRenderedLines = () =>
      page.evaluate(() => {
        const el = document.querySelector('.codecrock[contenteditable]')!;
        const lineHeight = parseFloat(getComputedStyle(el).lineHeight) || 24;
        return el.scrollHeight / lineHeight;
      });

    const getCaretState = () =>
      page.evaluate(() => {
        const el = document.querySelector('.codecrock[contenteditable]')!;
        const sel = el.getRootNode().getSelection()!;
        const range = sel.getRangeAt(0).cloneRange();
        const before = document.createRange();
        before.selectNodeContents(el);
        before.setEnd(range.startContainer, range.startOffset);
        return {
          focused: document.activeElement === el,
          inTextNode: range.startContainer.nodeType === Node.TEXT_NODE,
          textBeforeCaret: before.toString(),
        };
      });

    await codeBlock.click();
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Delete');
    await page.keyboard.type('fresh');
    await expect
      .poll(() => getDocText(), { timeout: 5_000 })
      .toBe('fresh');

    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);

    await expect
      .poll(() => getDocText(), { timeout: 5_000 })
      .toBe('fresh\n');

    const caret = await getCaretState();
    console.log('CARET_AFTER_ENTER', JSON.stringify(caret));
    expect(caret.focused).toBe(true);
    expect(caret.inTextNode).toBe(true);
    expect(caret.textBeforeCaret.endsWith('\n')).toBe(true);

    // The gutter must show line number 2 for the new (empty) line.
    await expect
      .poll(getLineNumberText, { timeout: 5_000 })
      .toBe('1\n2\n');

    // And the empty line must actually RENDER (Chromium creates no line
    // box for a trailing newline — Decorator appends <br> to force it).
    await expect
      .poll(getRenderedLines, { timeout: 5_000 })
      .toBeGreaterThan(1.5);

    await page.keyboard.type('x');
    await expect
      .poll(() => getDocText(), { timeout: 5_000 })
      .toBe('fresh\nx');
  });
});
