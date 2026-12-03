import type { Page } from '@playwright/test';

export function caretRowCol(page: Page): Promise<[number, number] | null> {
  return page.evaluate(() => {
    const el = document.activeElement;
    const sel = document.getSelection()!;
    if (!el || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    const pre = document.createRange();
    pre.selectNodeContents(el);
    pre.setEnd(range.endContainer, range.endOffset);
    const before = pre.toString();
    const lines = before.split('\n');
    return [lines.length - 1, lines[lines.length - 1].length];
  });
}
