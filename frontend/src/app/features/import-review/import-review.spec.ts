import { TestbedHarnessEnvironment } from '@angular/cdk/testing/testbed';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatButtonHarness } from '@angular/material/button/testing';
import { MatCheckboxHarness } from '@angular/material/checkbox/testing';
import { MatInputHarness, MatNativeSelectHarness } from '@angular/material/input/testing';
import { MatRadioButtonHarness } from '@angular/material/radio/testing';
import { provideRouter, Router } from '@angular/router';
import { vi } from 'vitest';
import { Api } from '../../core/api';
import { Localization } from '../../core/i18n/localization';
import { Workspace } from '../../core/workspace';
import { AccountsService } from '../accounts/accounts.service';
import { CategoriesService } from '../categories/categories.service';
import { ImportReview } from './import-review';

const draft = {
  id: 'draft',
  status: 'pending',
  sourceType: 'receipt',
  createdAt: '2026-01-01',
  transactionId: null,
  suggestedAccountId: null,
  categoryDecision: { categoryId: null },
  reviewFlags: [],
  possibleDuplicates: [
    {
      id: 'old',
      transactionDate: '2026-01-01',
      amountMinor: '1200',
      currency: 'RSD',
      merchant: 'Shop',
    },
  ],
  draft: {
    type: 'expense',
    status: 'pending',
    date: '2026-01-01',
    amountMinor: '1200',
    currency: 'RSD',
    merchant: 'Shop',
    recipient: null,
    feeMinor: null,
    purchaseAmountMinor: null,
    purchaseCurrency: null,
    debitAmountMinor: null,
    debitCurrency: null,
    items: [],
  },
};
async function setup(currency = 'RSD') {
  const request = vi.fn(async (path: string, method?: string, body?: unknown) => {
    if (path.endsWith('/preview')) return { ...draft, draft: { ...draft.draft, currency } };
    if (path.endsWith('/confirm')) return { transactionId: 'posted' };
    if (path.includes('/transactions?')) return { transactions: [], nextCursor: null };
    return { drafts: [] };
  });
  TestBed.configureTestingModule({
    imports: [ImportReview],
    providers: [
      provideRouter([]),
      {
        provide: Api,
        useValue: { selectedId: signal('h'), request, handleError: async () => 'Error' },
      },
      {
        provide: AccountsService,
        useValue: {
          list: async () => ({
            accounts: [
              { id: 'a', name: 'Cash', currency, status: 'active' },
              { id: 'usd', name: 'Dollar cash', currency: 'USD', status: 'active' },
            ],
          }),
        },
      },
      {
        provide: CategoriesService,
        useValue: {
          list: async () => ({
            categories: [{ id: 'c', name: 'Food', type: 'expense', status: 'active' }],
          }),
        },
      },
      { provide: Workspace, useValue: { load: vi.fn() } },
    ],
  });
  const fixture = TestBed.createComponent(ImportReview);
  await fixture.whenStable();
  const component = fixture.componentInstance as unknown as {
    source: { patchValue(v: object): void };
    form: { patchValue(v: object): void };
    preview(): Promise<void>;
    confirm(): Promise<void>;
    fieldIssue(): { field: string; message: string } | null;
  };
  return { fixture, component, request };
}
it('requires settlement and duplicate acknowledgement before posting', async () => {
  const { fixture, component, request } = await setup();
  component.source.patchValue({ sourceType: 'sms', text: 'Example bank message' });
  await component.preview();
  component.form.patchValue({ accountId: 'a', categoryId: 'c' });
  await component.confirm();
  expect(component.fieldIssue()?.field).toBe('import-decision-post');
  component.form.patchValue({ confirmationMode: 'post' });
  await component.confirm();
  expect(component.fieldIssue()?.field).toBe('import-settlementConfirmed');
  const page = TestbedHarnessEnvironment.loader(fixture);
  const settlement = await page.getHarness(MatCheckboxHarness);
  expect(document.activeElement?.id).toBe('import-settlementConfirmed-input');
  expect(document.activeElement?.getAttribute('aria-describedby')).toBe(
    'import-settlementConfirmed-error',
  );
  await settlement.check();
  expect(component.fieldIssue()).toBeNull();
  await component.confirm();
  const call = request.mock.calls.find(([path]) => path.endsWith('/confirm'));
  expect(call?.[2]).toMatchObject({
    mode: 'post',
    settlementConfirmed: true,
    transaction: { accountId: 'a', categoryId: 'c', amountMinor: '1200' },
  });
});
it('posts an import in its account currency with no exchange rate but rejects an incomplete pair', async () => {
  const { fixture, component, request } = await setup('EUR');
  component.source.patchValue({ sourceType: 'sms', text: 'Example bank message' });
  await component.preview();
  component.form.patchValue({
    accountId: 'a',
    categoryId: 'c',
    confirmationMode: 'post',
    settlementConfirmed: true,
    exchangeRate: '117.5',
  });
  await component.confirm();
  await fixture.whenStable();
  expect(document.activeElement?.id).toBe('import-exchangeRateSource');
  expect(component.fieldIssue()?.field).toBe('import-exchangeRateSource');
  expect(request.mock.calls.some(([path]) => path.endsWith('/confirm'))).toBe(false);

  component.form.patchValue({ exchangeRateSource: 'Manual' });
  const account = (fixture.nativeElement as HTMLElement).querySelector<HTMLSelectElement>(
    '#import-accountId',
  )!;
  account.value = 'usd';
  account.dispatchEvent(new Event('change', { bubbles: true }));
  await fixture.whenStable();
  await component.confirm();
  const call = request.mock.calls.find(([path]) => path.endsWith('/confirm'));
  expect(call?.[2]).toMatchObject({
    mode: 'post',
    transaction: {
      currency: 'USD',
      amountMinor: '1200',
      exchangeRate: null,
      exchangeRateSource: null,
    },
  });
});
it('edits receipt lines in Material fields and attaches without a posting body', async () => {
  const { fixture, component, request } = await setup();
  const i18n = TestBed.inject(Localization);
  i18n.language.set('ru');
  const page = TestbedHarnessEnvironment.loader(fixture);
  const button = (text: string) => MatButtonHarness.with({ text: i18n.t(text) });
  component.source.patchValue({ sourceType: 'sms', text: 'Example bank message' });
  await (await page.getHarness(button('Preview and save'))).click();
  const attach = await page.getHarness(
    MatRadioButtonHarness.with({ label: i18n.t('Attach to an existing expense') }),
  );
  await attach.check();
  const submit = await page.getHarness(button('Attach receipt'));
  await submit.click();
  expect(component.fieldIssue()?.field).toBe('import-existingExpenseId');
  expect(document.activeElement?.id).toBe('import-existingExpenseId');
  expect(document.activeElement?.getAttribute('aria-describedby')).toBe(
    'import-existingExpenseId-error',
  );
  expect(request.mock.calls.some(([path]) => path.endsWith('/confirm'))).toBe(false);
  const expense = await page.getHarness(
    MatNativeSelectHarness.with({ selector: '#import-existingExpenseId' }),
  );
  await expense.selectOptions({ text: /Shop/ });
  await (await page.getHarness(button('Add item'))).click();
  const item = (field: string) =>
    page.getHarness(MatInputHarness.with({ selector: '#import-item-' + field + '-0' }));
  await (await item('name')).setValue('Test receipt line');
  await (await item('quantity')).setValue('2');
  const price = await item('unitPrice');
  await price.setValue('1,255');
  await submit.click();
  expect(document.activeElement?.id).toBe('import-item-unitPrice-0');
  expect(document.activeElement?.getAttribute('aria-invalid')).toBe('true');
  expect(document.activeElement?.getAttribute('aria-describedby')).toBe(
    'import-item-unitPrice-0-error',
  );
  await price.setValue('1,25');
  await (await item('amount')).setValue('2,50');
  await submit.click();
  const call = request.mock.calls.find(([path]) => path.endsWith('/confirm'));
  expect(call?.[2]).toEqual({
    mode: 'attach',
    transactionId: 'old',
    items: [
      { name: 'Test receipt line', quantity: '2', unitPriceMinor: '125', amountMinor: '250' },
    ],
  });
});
it('retries the original source after recognition fails', async () => {
  const { component, request } = await setup();
  request.mockImplementationOnce(async () => {
    throw new Error('offline');
  });
  component.source.patchValue({ sourceType: 'sms', text: 'First message' });
  await component.preview();
  component.source.patchValue({ text: 'Changed message' });
  (component as unknown as { retry(): void }).retry();
  await vi.waitFor(() =>
    expect(request.mock.calls.filter(([path]) => path.endsWith('/preview'))).toHaveLength(2),
  );
  const calls = request.mock.calls.filter(([path]) => path.endsWith('/preview'));
  expect(calls[1][2]).toEqual({ sourceType: 'sms', text: 'First message' });
});

it('retains review corrections through account creation and revalidates stale choices', async () => {
  const { fixture, component } = await setup();
  component.source.patchValue({ sourceType: 'sms', text: 'Receipt' });
  await component.preview();
  component.form.patchValue({
    merchant: 'Corrected shop',
    note: 'My note',
    confirmationMode: 'post',
    accountId: 'a',
  });
  const router = TestBed.inject(Router);
  const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
  const review = component as unknown as {
    addAccount(): Promise<void>;
    returnedReview: unknown;
    populate(value: unknown): void;
    restoreReview(value: unknown, household: string): void;
    form: { getRawValue(): Record<string, unknown> };
  };
  await review.addAccount();
  const saved = navigate.mock.calls[0][1]?.info;
  review.returnedReview = saved;
  review.populate(draft);
  review.restoreReview(draft, 'h');
  expect(review.form.getRawValue()).toMatchObject({
    merchant: 'Corrected shop',
    note: 'My note',
    confirmationMode: 'post',
    accountId: 'a',
  });
  review.populate(draft);
  review.restoreReview(
    { ...draft, possibleDuplicates: [{ ...draft.possibleDuplicates[0], amountMinor: '1300' }] },
    'h',
  );
  expect(review.form.getRawValue()).toMatchObject({
    merchant: 'Corrected shop',
    note: 'My note',
    confirmationMode: '',
  });
  review.populate(draft);
  review.restoreReview({ ...draft, suggestedAccountId: 'usd' }, 'h');
  expect(review.form.getRawValue()).toMatchObject({ accountId: 'a' });
  review.returnedReview = {
    ...(saved as object),
    form: { ...(saved as { form: object }).form, accountId: 'archived' },
  };
  review.populate(draft);
  review.restoreReview(draft, 'h');
  expect(review.form.getRawValue()).toMatchObject({ accountId: '' });
  review.populate(draft);
  review.restoreReview({ ...draft, id: 'another-draft' }, 'h');
  expect(review.form.getRawValue()).toMatchObject({ merchant: 'Shop', note: '' });
  review.populate(draft);
  review.restoreReview(draft, 'other-household');
  expect(review.form.getRawValue()).toMatchObject({
    merchant: 'Shop',
    note: '',
    confirmationMode: '',
  });
  fixture.destroy();
});

it('restores a returned review after a failed draft load only once', async () => {
  const { component, request } = await setup();
  component.source.patchValue({ sourceType: 'sms', text: 'Receipt' });
  await component.preview();
  component.form.patchValue({
    merchant: 'Corrected shop',
    note: 'My note',
    confirmationMode: 'post',
  });
  const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
  const review = component as unknown as {
    addAccount(): Promise<void>;
    open(id: string): Promise<void>;
    returnedReview: unknown;
    form: { getRawValue(): Record<string, unknown> };
  };
  await review.addAccount();
  review.returnedReview = navigate.mock.calls[0][1]?.info;
  request.mockImplementationOnce(async () => {
    throw new Error('offline');
  });
  await review.open('draft');
  request.mockImplementationOnce(async () => draft);
  await review.open('draft');
  expect(review.form.getRawValue()).toMatchObject({
    merchant: 'Corrected shop',
    note: 'My note',
    confirmationMode: 'post',
  });
  request.mockImplementationOnce(async () => draft);
  await review.open('draft');
  expect(review.form.getRawValue()).toMatchObject({
    merchant: 'Shop',
    note: '',
    confirmationMode: '',
  });
});
