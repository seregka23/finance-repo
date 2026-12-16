// Run against `npm start --prefix frontend`: node frontend/tests/transaction-editor-viewport.mjs
// All API data is synthetic; this exercises browser layout and UI actions, not backend persistence.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/chromium',
  headless: true,
  args: ['--no-sandbox'],
});
try {
  const page = await browser.newPage({ viewport: { width: 320, height: 780 } });
  const account = {
    id: 'a',
    name: 'Synthetic card',
    type: 'card',
    currency: 'RSD',
    ownerMemberId: null,
    designation: 'personal',
    bankName: 'Test bank',
    cardLastFour: '1234',
    status: 'active',
    version: 1,
    currencyLocked: false,
    balanceMinor: '0',
    reservedMinor: '0',
    availableMinor: '0',
    createdAt: '2026-12-14T00:00:00Z',
    updatedAt: '2026-12-14T00:00:00Z',
  };
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    let data;
    if (path.endsWith('/auth/config')) data = { configured: true, signInUrl: '/login' };
    else if (path.endsWith('/session'))
      data = {
        user: { email: 'test@example.com' },
        households: [
          {
            id: 'h',
            name: 'Test',
            role: 'owner',
            baseCurrency: 'RSD',
            timeZone: 'UTC',
            memberId: 'u',
          },
        ],
      };
    else if (path.endsWith('/workspace'))
      data = {
        counts: { accounts: 1, transactions: 0, plans: 0, reserves: 0, accountMovements: 0 },
        capabilities: {
          accounts: true,
          transactions: true,
          imports: true,
          budgets: true,
          reserves: true,
          reports: true,
        },
      };
    else if (path.endsWith('/members')) data = { members: [], invitations: [] };
    else if (path.endsWith('/transactions')) data = { transactions: [], nextCursor: null };
    else if (path.includes('/categories'))
      data = {
        categories: [
          {
            id: 'c',
            name: 'A very long synthetic category name for testing',
            type: 'expense',
            status: 'active',
          },
        ],
      };
    else if (path.endsWith('/reserves')) data = { reserves: [] };
    else if (path.endsWith('/movements')) data = { movements: [], nextCursor: null };
    else if (path.endsWith('/accounts') && method === 'GET') data = { accounts: [account] };
    else throw new Error(`Unexpected request: ${method} ${path}`);
    await route.fulfill({ json: data });
  });
  await page.goto(process.env.FINANCE_FRONTEND_URL ?? 'http://127.0.0.1:4200/transactions');
  await page.getByRole('button', { name: 'Add transaction', exact: true }).click();
  const editor = page.getByRole('dialog');
  await editor.locator('[formControlName=amount]').fill('100');
  await editor.locator('[formControlName=categoryId]').selectOption('c');
  await page.evaluate(() => {
    Object.defineProperty(window.visualViewport, 'height', { configurable: true, value: 318 });
    Object.defineProperty(window.visualViewport, 'offsetTop', { configurable: true, value: 120 });
    window.visualViewport.dispatchEvent(new Event('resize'));
  });
  const simulated = await editor.locator('mat-dialog-actions').boundingBox();
  assert(
    simulated && simulated.y >= 120 && simulated.y + simulated.height <= 438,
    'Footer must fit the visual viewport',
  );
  await page.evaluate(() => {
    delete window.visualViewport.height;
    delete window.visualViewport.offsetTop;
    window.visualViewport.dispatchEvent(new Event('resize'));
  });
  await editor.locator('mat-dialog-actions button').evaluateAll((buttons) => {
    buttons[0].textContent = 'Отменить изменения';
    buttons[1].textContent = 'Сохранить транзакцию';
  });
  for (const height of [780, 510, 318]) {
    await page.setViewportSize({ width: 320, height });
    await editor.locator('[formControlName=categoryId]').focus();
    await page.keyboard.press('Tab');
    const date = editor.locator('[formControlName=transactionDate]');
    assert(await date.evaluate((element) => element.matches(':focus')), 'Tab must focus date');
    const focused = await date.boundingBox();
    const content = await editor.locator('mat-dialog-content').boundingBox();
    assert(
      focused &&
        content &&
        focused.y >= content.y &&
        focused.y + focused.height <= content.y + content.height,
      'Focused date must remain visible in the scroll area',
    );
    const geometry = await editor.evaluate((form) => {
      const content = form.querySelector('mat-dialog-content');
      const actions = form.querySelector('mat-dialog-actions');
      const before = actions.getBoundingClientRect().toJSON();
      content.scrollTop = 0;
      content.scrollTop = content.scrollHeight;
      return { before, after: actions.getBoundingClientRect().toJSON(), scroll: content.scrollTop };
    });
    assert(
      geometry.before.top >= 0 && geometry.before.bottom <= height,
      `footer outside ${height}px`,
    );
    assert.equal(
      geometry.before.y,
      geometry.after.y,
      'Footer must remain stationary while fields scroll',
    );
    assert(geometry.scroll > 0, 'Fields must scroll');
    assert.equal(await editor.locator('mat-dialog-actions button:visible').count(), 2);
    for (const button of await editor.locator('mat-dialog-actions button:visible').all()) {
      const box = await button.boundingBox();
      assert(
        box && box.y >= 0 && box.y + box.height <= height && box.x >= 0 && box.x + box.width <= 320,
      );
      await button.click({ trial: true });
    }
    console.log(`PASS 320x${height}`);
  }
} finally {
  await browser.close();
}
