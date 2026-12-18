import { expect, test } from '@playwright/test';

import { autoAcceptDialogs } from './editor.ts';

test.describe('Mock OIDC authentication', () => {
  test('login through the mock provider', async ({ page }) => {
    autoAcceptDialogs(page);
    await page.goto('/examples-frame/browser-yjs/');

    await expect(page.getByText('Mock OIDC authorize')).toBeVisible({
      timeout: 15_000,
    });

    await page.getByRole('link', { name: 'Authorize' }).click();

    await expect(page).toHaveURL(/examples-frame\/browser-yjs\//);
    await expect(page.locator('.kb-editor')).toBeVisible({
      timeout: 15_000,
    });
  });
});
