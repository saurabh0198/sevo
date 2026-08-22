// @critical — memory inspector deliverable 4: renders seeded memories,
// and delete-all's 3-step confirm flow (open confirm, type DELETE,
// click confirm — same pattern as account deletion) actually empties
// the list end to end.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');

const CREDS_FILE = path.join(__dirname, '.testuser.json');

test.describe('@critical memory inspector', () => {
  test('renders seeded memories and delete-all clears them', async ({ page }) => {
    const { email, password, memoryContent } = JSON.parse(fs.readFileSync(CREDS_FILE, 'utf8'));

    await page.goto('/');
    await page.fill('#signinEmail', email);
    await page.fill('#signinPassword', password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.locator('#userInput')).toBeVisible({ timeout: 20000 });

    await page.click('button[aria-label="Settings"]');
    await expect(page.locator('#settingsPanel')).toBeVisible();

    // The seeded memory renders with its real content and type badge
    await expect(page.locator('#memoryList .memory-item')).toHaveCount(1, { timeout: 10000 });
    await expect(page.locator('#memoryList .memory-content')).toHaveText(memoryContent);
    await expect(page.locator('#memoryList .memory-type-badge')).toHaveText('semantic');
    await expect(page.locator('#memoryEmpty')).toBeHidden();

    // Step 1: open the confirm step (memory-specific button, not the
    // account-deletion one that's also on this panel)
    await page.click('#memoryDeleteStep1 button');
    await expect(page.locator('#memoryDeleteStep2')).toBeVisible();

    // Wrong confirmation text should be rejected, not silently accepted
    await page.fill('#memoryDeleteConfirmInput', 'delete');
    await page.click('#memoryDeleteStep2 button.danger-btn-solid');
    await expect(page.locator('#memoryMessage')).toContainText('Type DELETE exactly');
    await expect(page.locator('#memoryList .memory-item')).toHaveCount(1, { timeout: 5000 });

    // Step 2 + 3: correct confirmation text, then click confirm
    await page.fill('#memoryDeleteConfirmInput', 'DELETE');
    await page.click('#memoryDeleteStep2 button.danger-btn-solid');

    await expect(page.locator('#memoryMessage')).toContainText('deleted', { timeout: 10000 });
    await expect(page.locator('#memoryEmpty')).toBeVisible();
    await expect(page.locator('#memoryList .memory-item')).toHaveCount(0);
  });
});
