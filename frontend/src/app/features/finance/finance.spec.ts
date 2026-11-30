import { OverlayContainer } from '@angular/cdk/overlay';
import { TestbedHarnessEnvironment } from '@angular/cdk/testing/testbed';
import { TestBed } from '@angular/core/testing';
import { MatButtonHarness } from '@angular/material/button/testing';
import { MATERIAL_ANIMATIONS } from '@angular/material/core';
import { MatDialogHarness } from '@angular/material/dialog/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { signal } from '@angular/core';
import { vi } from 'vitest';
import { Finance } from './finance';
import { Api } from '../../core/api';
import { Workspace } from '../../core/workspace';
import { CategoriesService } from '../categories/categories.service';
import { AccountsService } from '../accounts/accounts.service';

beforeEach(() => localStorage.setItem('family-finance-language', 'en'));
afterEach(() => localStorage.removeItem('family-finance-language'));
const session = { households: [{ id: 'h', baseCurrency: 'RSD', timeZone: 'UTC' }] };
const result = {
  month: '2026-11',
  monthTransactionCount: 2,
  matchedTransactionCount: 1,
  totals: {
    incomeMinor: '100',
    expenseMinor: '-500',
    netMinor: '600',
    missingFxCount: 1,
    originalCurrencies: [
      { currency: 'EUR', incomeMinor: '0', expenseMinor: '123', netMinor: '-123' },
    ],
  },
  balances: [],
  byCategory: [{ categoryId: 'c', name: 'Food', expenseMinor: '-500', missingFxCount: 1 }],
  byMerchant: [],
};
it('labels incomplete RSD, retains original currency and sends literal filters', async () => {
  const request = vi.fn(async (path: string) => ({
    ...result,
    month: new URL(path, 'https://finance.example').searchParams.get('month') ?? result.month,
  }));
  TestBed.configureTestingModule({
    imports: [Finance],
    providers: [
      provideRouter([]),
      { provide: ActivatedRoute, useValue: { snapshot: { data: { page: 'Reports' } } } },
      {
        provide: Api,
        useValue: {
          selectedId: signal('h'),
          session: signal(session),
          request,
          handleError: async () => 'error',
        },
      },
      { provide: Workspace, useValue: { data: signal(null) } },
      {
        provide: CategoriesService,
        useValue: {
          list: async () => ({ categories: [{ id: 'c', name: 'Food', status: 'archived' }] }),
        },
      },
    ],
  });
  const fixture = TestBed.createComponent(Finance);
  await fixture.whenStable();
  const element = fixture.nativeElement as HTMLElement;
  const text = element.textContent;
  expect(text).toContain('incomplete known subtotals');
  expect(text).toContain('−5.00 RSD');
  expect(text).toContain('1.23 EUR');
  expect(text).toContain('archived');
  const month = element.querySelector<HTMLInputElement>('#report-month')!;
  expect(month.value).toBe('2026-11');
  month.value = '2026-10';
  month.dispatchEvent(new Event('input'));
  const category = element.querySelector<HTMLSelectElement>('#report-category')!;
  category.value = 'c';
  category.dispatchEvent(new Event('change'));
  const merchant = element.querySelector<HTMLInputElement>('#report-merchant')!;
  merchant.value = '%_shop';
  merchant.dispatchEvent(new Event('input'));
  const page = TestbedHarnessEnvironment.loader(fixture);
  await (await page.getHarness(MatButtonHarness.with({ text: 'Apply filters' }))).click();
  await fixture.whenStable();
  expect(request).toHaveBeenLastCalledWith(
    '/households/h/reports/monthly?month=2026-10&categoryId=c&merchant=%25_shop',
  );
  expect(element.textContent).toContain('Cash flow · October 2026');
  await (await page.getHarness(MatButtonHarness.with({ text: 'Reset filters' }))).click();
  expect(request).toHaveBeenLastCalledWith('/households/h/reports/monthly?month=2026-10');
  expect(month.value).toBe('2026-10');
  expect(category.value).toBe('');
  expect(merchant.value).toBe('');
});

it('retains dashboard values and restores focus from the transaction chooser', async () => {
  const list = vi
    .fn()
    .mockRejectedValueOnce(new Error('Unavailable'))
    .mockResolvedValueOnce({ accounts: [] })
    .mockResolvedValue({ accounts: [{ status: 'active' }] });
  const request = vi.fn().mockResolvedValue({
    month: '2026-11',
    totals: result.totals,
    balances: [
      { currency: 'EUR', balanceMinor: '123456', reservedMinor: '765', availableMinor: '122691' },
    ],
    recentTransactions: [
      {
        id: 'transfer',
        transactionDate: '2026-11-01',
        type: 'transfer',
        accountName: 'Euro wallet',
        toAccountName: 'RSD wallet',
        amountMinor: '123',
        currency: 'EUR',
        creditAmountMinor: '14400',
        creditCurrency: 'RSD',
      },
    ],
  });
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: MATERIAL_ANIMATIONS, useValue: { animationsDisabled: true } },
      { provide: ActivatedRoute, useValue: { snapshot: { data: { page: 'Dashboard' } } } },
      { provide: Workspace, useValue: { data: signal(null) } },
      { provide: Api, useValue: { selectedId: signal('h'), session: signal(session), request } },
      { provide: AccountsService, useValue: { list } },
    ],
  });
  const fixture = TestBed.createComponent(Finance);
  await fixture.whenStable();
  const element = fixture.nativeElement as HTMLElement;
  expect(element.textContent).toContain('1,234.56 EUR');
  expect(element.textContent).toContain('Available: 1,226.91 EUR');
  expect(element.textContent).toContain('Reserved: 7.65 EUR');
  expect(element.textContent).toContain('Nov 1, 2026');
  expect(element.textContent).toMatch(/1\.23 EUR\s*→ 144\.00 RSD/);

  const page = TestbedHarnessEnvironment.loader(fixture);
  const dialogs = TestbedHarnessEnvironment.documentRootLoader(fixture);
  const opener = await page.getHarness(MatButtonHarness.with({ text: 'Add transaction' }));
  await opener.click();
  const chooser = await dialogs.getHarness(MatDialogHarness);
  const overlay = TestBed.inject(OverlayContainer).getContainerElement();
  expect(await chooser.getTitleText()).toBe('Add transaction');
  expect(await chooser.getContentText()).toContain('Unable to load accounts.');
  await (await chooser.getHarness(MatButtonHarness.with({ text: 'Retry' }))).click();
  expect(await chooser.getContentText()).toContain('Add an active account');
  const manual = await chooser.getHarness(MatButtonHarness.with({ text: 'Enter manually' }));
  expect(await manual.isDisabled()).toBe(true);
  expect(overlay.querySelector('a[href="/accounts"]')).not.toBeNull();
  await chooser.close();
  expect(await dialogs.hasHarness(MatDialogHarness)).toBe(false);
  expect(await (await opener.host()).isFocused()).toBe(true);

  await opener.click();
  await dialogs.getHarness(MatDialogHarness);
  expect(overlay.querySelector('a[href="/transactions?create=1"]')?.textContent).toContain(
    'Enter manually',
  );
  expect(overlay.querySelector('a[href="/transactions/import?source=sms"]')).not.toBeNull();
  expect(overlay.querySelector('a[href="/transactions/import?source=screenshot"]')).not.toBeNull();
});
it('ignores an older household dashboard response', async () => {
  let first!: (value: unknown) => void;
  const selectedId = signal('a');
  const request = vi.fn().mockImplementation((path: string) =>
    path.includes('/a/')
      ? new Promise((resolve) => (first = resolve))
      : Promise.resolve({
          month: '2026-11',
          totals: {
            incomeMinor: '0',
            expenseMinor: '0',
            netMinor: '0',
            missingFxCount: 0,
            originalCurrencies: [],
          },
          balances: [],
          recentTransactions: [],
        }),
  );
  const sessions = {
    households: [
      { id: 'a', baseCurrency: 'RSD', timeZone: 'UTC' },
      { id: 'b', baseCurrency: 'RSD', timeZone: 'UTC' },
    ],
  };
  TestBed.configureTestingModule({
    imports: [Finance],
    providers: [
      provideRouter([]),
      { provide: ActivatedRoute, useValue: { snapshot: { data: { page: 'Dashboard' } } } },
      {
        provide: Api,
        useValue: {
          selectedId,
          session: signal(sessions),
          request,
          handleError: async () => 'error',
        },
      },
      { provide: Workspace, useValue: { data: signal(null) } },
    ],
  });
  const fixture = TestBed.createComponent(Finance);
  fixture.detectChanges();
  selectedId.set('b');
  fixture.detectChanges();
  await fixture.whenStable();
  first({ month: 'old', totals: {}, balances: [], recentTransactions: [] });
  await Promise.resolve();
  fixture.detectChanges();
  expect(
    (fixture.componentInstance as unknown as { dashboard(): { month: string } | null }).dashboard()
      ?.month,
  ).toBe('2026-11');
});
