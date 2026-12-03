import { expect, type Page } from '@playwright/test';

/**
 * Wait until the debounced workspace snapshot has reached the markdown
 * preview. The first selection event may fire before the snapshot exists,
 * so keep clicking the heading until the preview shows `text`.
 */
export async function waitForPreview(page: Page, text: string) {
  const heading = page.locator('.kb-editor').getByText(text).first();
  await expect.poll(
    async () => {
      await heading.click();
      return await page.evaluate(
        () => document.getElementById('markdown')?.textContent ?? '',
      );
    },
    { timeout: 10_000 },
  ).toContain(text);
}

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
