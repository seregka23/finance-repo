// Run against `npm start --prefix frontend`: node frontend/tests/account-editor-viewport.mjs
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
    id: 'a', name: 'Synthetic card', type: 'card', currency: 'RSD',
    ownerMemberId: null, designation: 'personal', bankName: 'Test bank', cardLastFour: '1234',
    status: 'active', version: 1, currencyLocked: false,
    balanceMinor: '0', reservedMinor: '0', availableMinor: '0',
    createdAt: '2026-12-14T00:00:00Z', updatedAt: '2026-12-14T00:00:00Z',
  };
  let creates = 0, updates = 0;
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    let data;
    if (path.endsWith('/auth/config')) data = { configured: true, signInUrl: '/login' };
    else if (path.endsWith('/session')) data = {
      user: { email: 'test@example.com' },
      households: [{ id: 'h', name: 'Test', role: 'owner', baseCurrency: 'RSD', timeZone: 'UTC', memberId: 'u' }],
    };
    else if (path.endsWith('/workspace')) data = { counts: { accounts: 1, transactions: 0, plans: 0, reserves: 0, accountMovements: 0 }, capabilities: { accounts: true, transactions: true, imports: true, budgets: true, reserves: true, reports: true } };
    else if (path.endsWith('/members')) data = { members: [], invitations: [] };
    else if (path.endsWith('/movements')) data = { movements: [], nextCursor: null };
    else if (path.endsWith('/accounts') && method === 'GET') data = { accounts: [account] };
    else if (path.endsWith('/accounts') && method === 'POST') { creates++; data = account; }
    else if (path.endsWith('/accounts/a')) { if (method === 'PATCH') updates++; data = account; }
    else throw new Error(`Unexpected request: ${method} ${path}`);
    await route.fulfill({ json: data });
  });
  await page.goto(process.env.FINANCE_FRONTEND_URL ?? 'http://127.0.0.1:4200/accounts');
  for (const mode of ['create', 'edit']) {
    await page.setViewportSize({ width: 320, height: 780 });
    if (mode === 'create') await page.getByRole('button', { name: 'Add account', exact: true }).click();
    else {
      await page.getByRole('button', { name: 'View Synthetic card', exact: true }).click();
      await page.getByRole('button', { name: 'Edit account', exact: true }).click();
    }
    const editor = page.locator('.account-editor');
    await editor.locator('[formControlName=name]').fill('Synthetic card');
    await editor.locator('[formControlName=type]').selectOption('card');
    await editor.locator('#account-bank-name').fill('Test bank');
    await editor.locator('#account-card-last-four').fill('1234');
    for (const height of [780, 510, 318]) {
      await editor.locator('#account-card-last-four').focus();
      await page.setViewportSize({ width: 320, height });
      const geometry = await editor.evaluate(form => {
        const content = form.querySelector('mat-dialog-content');
        const actions = form.querySelector('mat-dialog-actions');
        const before = actions.getBoundingClientRect().toJSON();
        content.scrollTop = 0;
        content.scrollTop = content.scrollHeight;
        return { before, after: actions.getBoundingClientRect().toJSON(), scroll: content.scrollTop };
      });
      assert(geometry.before.top >= 0 && geometry.before.bottom <= height, `${mode} footer outside ${height}px`);
      assert.equal(geometry.before.y, geometry.after.y, 'Footer must remain stationary while fields scroll');
      assert(geometry.scroll > 0, 'Fields must scroll');
      for (const button of await editor.locator('mat-dialog-actions button').all()) {
        const box = await button.boundingBox();
        assert(box && box.y >= 0 && box.y + box.height <= height && box.x >= 0 && box.x + box.width <= 320);
        await button.click({ trial: true });
        await button.focus();
        assert(await button.evaluate(el => el === document.activeElement));
      }
      console.log(`PASS ${mode} 320x${height}: footer bottom ${geometry.before.bottom}, fields scroll ${geometry.scroll}`);
    }
    await editor.locator('button[type=submit]').click();
    await editor.waitFor({ state: 'detached' });
  }
  assert.equal(creates, 1);
  assert.equal(updates, 1);
  console.log('PASS create and edit submissions at 320x318');
} finally {
  await browser.close();
}
