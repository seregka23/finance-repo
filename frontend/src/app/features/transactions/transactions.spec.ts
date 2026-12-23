import { OverlayContainer } from '@angular/cdk/overlay';
import { TestbedHarnessEnvironment } from '@angular/cdk/testing/testbed';
import { TestBed } from '@angular/core/testing';
import { MatButtonHarness } from '@angular/material/button/testing';
import { MATERIAL_ANIMATIONS } from '@angular/material/core';
import { MatDialogHarness } from '@angular/material/dialog/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { Transactions } from './transactions';
import { Api, ApiError } from '../../core/api';
import { Workspace } from '../../core/workspace';
import { Localization } from '../../core/i18n/localization';
import { AccountsService } from '../accounts/accounts.service';
import { ReservesService } from '../reserves/reserves.service';
import { CategoriesService } from '../categories/categories.service';
import { FormGroup } from '@angular/forms';

beforeEach(() => {
  TestBed.configureTestingModule({
    providers: [{ provide: MATERIAL_ANIMATIONS, useValue: { animationsDisabled: true } }],
  });
});

async function setupSaveFocus(request: ReturnType<typeof vi.fn>) {
  TestBed.configureTestingModule({
    imports: [Transactions],
    providers: [
      provideRouter([]),
      {
        provide: Api,
        useValue: {
          selectedId: () => 'h',
          session: () => ({ households: [{ id: 'h', timeZone: 'UTC', memberId: 'm' }] }),
          request,
          handleError: async () => 'Unable to save. Please try again.',
        },
      },
      { provide: Workspace, useValue: { load: vi.fn() } },
      {
        provide: AccountsService,
        useValue: {
          list: async () => ({
            accounts: [{ id: 'a', name: 'Cash', status: 'active', currency: 'RSD' }],
          }),
          members: async () => ({ members: [] }),
        },
      },
      { provide: ReservesService, useValue: { list: async () => ({ reserves: [] }) } },
      {
        provide: CategoriesService,
        useValue: {
          list: async () => ({
            categories: [{ id: 'c', name: 'Food', status: 'active', type: 'expense' }],
          }),
        },
      },
    ],
  });
  const fixture = TestBed.createComponent(Transactions);
  await fixture.whenStable();
  const c = fixture.componentInstance as unknown as {
    create(): void;
    edit(row: object): void;
    form: FormGroup;
  };
  return { fixture, c };
}

it('keeps the creation save focused through a failed request and permits retry', async () => {
  let reject!: (error: Error) => void;
  const request = vi.fn().mockImplementation((_path: string, method?: string) =>
    method === 'POST'
      ? new Promise((_, fail) => {
          reject = fail;
        })
      : Promise.resolve({ transactions: [], nextCursor: null }),
  );
  const { fixture, c } = await setupSaveFocus(request);
  c.create();
  c.form.patchValue({
    transactionDate: '2026-11-01',
    accountId: 'a',
    categoryId: 'c',
    amount: '5',
    merchant: 'Draft',
  });
  await fixture.whenStable();
  const overlay = TestBed.inject(OverlayContainer).getContainerElement();
  const save = overlay.querySelector<HTMLButtonElement>('button[form="transaction-create-form"]')!;
  save.focus();
  save.click();
  await fixture.whenStable();
  expect(save.disabled).toBe(true);
  save.click();
  expect(request.mock.calls.filter(([, method]) => method === 'POST')).toHaveLength(1);
  save.blur();
  reject(new ApiError('UNAVAILABLE', 'unavailable', 503));
  await vi.waitFor(() => expect(save.disabled).toBe(false));
  await fixture.whenStable();
  expect(document.activeElement).toBe(save);
  expect(save.disabled).toBe(false);
  expect(overlay.querySelector('[role="alert"]')?.textContent).toContain('Unable to save');
  expect(c.form.value.merchant).toBe('Draft');
  save.click();
  expect(request.mock.calls.filter(([, method]) => method === 'POST')).toHaveLength(2);
});

it('focuses conflict review and requires acknowledgement before retrying with the current version', async () => {
  let reject!: (error: Error) => void;
  const row = {
    id: 't',
    type: 'expense',
    transactionDate: '2026-11-01',
    status: 'posted',
    version: 4,
    authorMemberId: 'm',
    merchant: 'Original',
    note: null,
    accountId: 'a',
    categoryId: 'c',
    amountMinor: '500',
    currency: 'RSD',
  };
  const fresh = { ...row, version: 5, merchant: 'Updated elsewhere' };
  const request = vi.fn().mockImplementation((path: string, method?: string) => {
    if (method === 'PATCH')
      return new Promise((_, fail) => {
        reject = fail;
      });
    if (path.endsWith('/t')) return Promise.resolve(fresh);
    return Promise.resolve({ transactions: [], nextCursor: null });
  });
  const { fixture, c } = await setupSaveFocus(request);
  c.edit(row);
  c.form.patchValue({ merchant: 'My draft' });
  await fixture.whenStable();
  await new Promise(requestAnimationFrame);
  const save = fixture.nativeElement.querySelector('#transaction-edit-save') as HTMLButtonElement;
  save.focus();
  save.click();
  await fixture.whenStable();
  expect(save.disabled).toBe(true);
  save.blur();
  reject(new ApiError('VERSION_CONFLICT', 'conflict', 409));
  await vi.waitFor(() =>
    expect(document.activeElement?.id).toBe('transaction-conflict-acknowledge'),
  );
  await fixture.whenStable();
  expect(document.activeElement?.id).toBe('transaction-conflict-acknowledge');
  expect(c.form.value.merchant).toBe('My draft');
  save.click();
  expect(request.mock.calls.filter(([, method]) => method === 'PATCH')).toHaveLength(1);
  (document.activeElement as HTMLButtonElement).click();
  await fixture.whenStable();
  save.focus();
  save.click();
  const patches = request.mock.calls.filter(([, method]) => method === 'PATCH');
  expect(patches).toHaveLength(2);
  expect(patches[0][2]).toMatchObject({ version: 4, merchant: 'My draft' });
  expect(patches[1][2]).toMatchObject({ version: 5, merchant: 'My draft' });
});

it('does not steal focus when the user moves elsewhere during a failed save', async () => {
  let reject!: (error: Error) => void;
  const request = vi.fn().mockImplementation((_path: string, method?: string) =>
    method === 'POST'
      ? new Promise((_, fail) => {
          reject = fail;
        })
      : Promise.resolve({ transactions: [], nextCursor: null }),
  );
  const { fixture, c } = await setupSaveFocus(request);
  c.create();
  c.form.patchValue({
    transactionDate: '2026-11-01',
    accountId: 'a',
    categoryId: 'c',
    amount: '5',
  });
  await fixture.whenStable();
  const overlay = TestBed.inject(OverlayContainer).getContainerElement();
  const save = overlay.querySelector<HTMLButtonElement>('#transaction-create-save')!;
  save.focus();
  save.click();
  await fixture.whenStable();
  const amount = overlay.querySelector<HTMLInputElement>('#transaction-amount')!;
  amount.focus();
  reject(new ApiError('UNAVAILABLE', 'unavailable', 503));
  await vi.waitFor(() => expect(save.disabled).toBe(false));
  await fixture.whenStable();
  expect(document.activeElement).toBe(amount);
});

it('keeps pagination on applied filters and suppresses duplicate rows', async () => {
  const request = vi
    .fn()
    .mockImplementation((path: string) =>
      Promise.resolve(
        path.includes('cursor=')
          ? { transactions: [{ id: 'one' }, { id: 'two' }], nextCursor: null }
          : { transactions: [{ id: 'one' }], nextCursor: 'next' },
      ),
    );
  const api = {
    selectedId: Object.assign(() => 'h', {}),
    session: () => ({ households: [{ id: 'h', timeZone: 'UTC' }] }),
    request,
    handleError: async () => 'error',
  };
  TestBed.configureTestingModule({
    imports: [Transactions],
    providers: [
      provideRouter([]),
      { provide: Api, useValue: api },
      { provide: Workspace, useValue: { load: vi.fn() } },
      {
        provide: AccountsService,
        useValue: { list: async () => ({ accounts: [] }), members: async () => ({ members: [] }) },
      },
      { provide: ReservesService, useValue: { list: async () => ({ reserves: [] }) } },
      { provide: CategoriesService, useValue: { list: async () => ({ categories: [] }) } },
    ],
  });
  const fixture = TestBed.createComponent(Transactions);
  await fixture.whenStable();
  const component = fixture.componentInstance as unknown as {
    filters: FormGroup;
    load(more?: boolean): Promise<void>;
    rows(): { id: string }[];
  };
  component.filters.patchValue({ search: 'first' });
  await component.load();
  component.filters.patchValue({ search: 'draft' });
  await component.load(true);
  expect(request.mock.calls.at(-1)?.[0]).toContain('search=first');
  expect(request.mock.calls.at(-1)?.[0]).not.toContain('draft');
  expect(component.rows().map((r) => r.id)).toEqual(['one', 'two']);
});

it('retries a failed filtered continuation with its cursor and keeps results focused', async () => {
  const rows = Array.from({ length: 52 }, (_, index) => ({
    id: `row-${index}`,
    type: 'expense',
    transactionDate: '2026-01-01',
    status: 'posted',
    merchant: `Transaction ${index}`,
    amountMinor: '100',
    currency: 'RSD',
  }));
  let continuationCalls = 0;
  const request = vi.fn().mockImplementation((path: string) => {
    if (!path.includes('cursor='))
      return Promise.resolve({ transactions: rows.slice(0, 50), nextCursor: 'original-cursor' });
    if (++continuationCalls === 1) return Promise.reject(new Error('503'));
    return Promise.resolve({ transactions: rows.slice(50), nextCursor: null });
  });
  TestBed.configureTestingModule({
    imports: [Transactions],
    providers: [
      provideRouter([]),
      {
        provide: Api,
        useValue: {
          selectedId: () => 'h',
          session: () => ({ households: [] }),
          request,
          handleError: async () => 'Service unavailable',
        },
      },
      { provide: Workspace, useValue: { load: vi.fn() } },
      {
        provide: AccountsService,
        useValue: { list: async () => ({ accounts: [] }), members: async () => ({ members: [] }) },
      },
      { provide: ReservesService, useValue: { list: async () => ({ reserves: [] }) } },
      { provide: CategoriesService, useValue: { list: async () => ({ categories: [] }) } },
    ],
  });
  const fixture = TestBed.createComponent(Transactions);
  await fixture.whenStable();
  const component = fixture.componentInstance as unknown as {
    filters: FormGroup;
    load(): Promise<void>;
  };
  component.filters.patchValue({ search: 'filtered' });
  await component.load();
  fixture.detectChanges();
  const element = fixture.nativeElement as HTMLElement;
  const button = (text: string) =>
    Array.from(element.querySelectorAll('button')).find((b) => b.textContent?.trim() === text)!;
  const originalRows = Array.from(element.querySelectorAll('.transaction-row'));
  expect(originalRows).toHaveLength(50);
  button('Load more').focus();
  button('Load more').click();
  await fixture.whenStable();
  expect(Array.from(element.querySelectorAll('.transaction-row'))).toEqual(originalRows);
  const lastOriginal = originalRows[49].querySelector('button');
  expect(document.activeElement).toBe(lastOriginal);
  expect(element.textContent).toContain('Service unavailable');
  button('Retry').focus();
  button('Retry').click();
  await fixture.whenStable();
  const allRows = Array.from(element.querySelectorAll('.transaction-row'));
  expect(allRows).toHaveLength(52);
  expect(allRows.slice(0, 50)).toEqual(originalRows);
  expect(new Set(allRows.map((row) => row.textContent)).size).toBe(52);
  expect(document.activeElement).toBe(lastOriginal);
  const calls = request.mock.calls.filter(([path]) => path.includes('cursor='));
  expect(calls).toHaveLength(2);
  expect(calls[0][0]).toContain('search=filtered');
  expect(calls[0][0]).toContain('cursor=original-cursor');
  expect(calls[1][0]).toBe(calls[0][0]);
});

it('rejects a reversed date range without changing applied export filters', async () => {
  const { c, requestBlob, request, fixture } = await setupExport();
  c.filters.patchValue({ search: 'valid' });
  await c.load();
  c.filters.patchValue({ dateFrom: '2026-12-31', dateTo: '2026-12-01' });
  request.mockClear();
  await c.load();
  fixture.detectChanges();
  await fixture.whenStable();
  expect(request).not.toHaveBeenCalled();
  const from = fixture.nativeElement.querySelector(
    '[formControlName=dateFrom]',
  ) as HTMLInputElement;
  expect(from.getAttribute('aria-describedby')).toContain('date-range-error');
  expect(fixture.nativeElement.querySelector('#date-range-error').textContent).toContain(
    'From date',
  );
  expect(document.activeElement).toBe(from);
  await c.exportCsv();
  expect(requestBlob).toHaveBeenCalledWith('/households/h/transactions/export?search=valid');
});

it('keeps a new draft when an earlier detail request completes late', async () => {
  let resolveDetail!: (value: unknown) => void;
  const detail = new Promise((resolve) => {
    resolveDetail = resolve;
  });
  const row = {
    id: 'old',
    type: 'expense',
    transactionDate: '2026-11-01',
    status: 'posted',
    version: 1,
    authorMemberId: 'm',
    merchant: 'Old',
    note: null,
  };
  const request = vi
    .fn()
    .mockImplementation((path: string) =>
      path.endsWith('/old') ? detail : Promise.resolve({ transactions: [], nextCursor: null }),
    );
  TestBed.configureTestingModule({
    imports: [Transactions],
    providers: [
      provideRouter([]),
      {
        provide: Api,
        useValue: {
          selectedId: () => 'h',
          session: () => ({ households: [{ id: 'h', timeZone: 'UTC', memberId: 'm' }] }),
          request,
          handleError: async () => 'error',
        },
      },
      { provide: Workspace, useValue: { load: vi.fn() } },
      {
        provide: AccountsService,
        useValue: {
          list: async () => ({ accounts: [{ id: 'a', status: 'active', currency: 'RSD' }] }),
          members: async () => ({ members: [] }),
        },
      },
      { provide: ReservesService, useValue: { list: async () => ({ reserves: [] }) } },
      { provide: CategoriesService, useValue: { list: async () => ({ categories: [] }) } },
    ],
  });
  const fixture = TestBed.createComponent(Transactions);
  await fixture.whenStable();
  const component = fixture.componentInstance as unknown as {
    open(item: typeof row): Promise<void>;
    create(): void;
    editing(): boolean;
    selected(): unknown;
    form: FormGroup;
  };
  const pending = component.open(row);
  component.create();
  component.form.patchValue({ merchant: 'Draft' });
  component.create();
  resolveDetail(row);
  await pending;
  expect(component.editing()).toBe(true);
  expect(component.selected()).toBeNull();
  expect(component.form.value.merchant).toBe('Draft');
});

it('validates transfer fields and asks before discarding an edited creation draft', async () => {
  const request = vi.fn().mockResolvedValue({ transactions: [], nextCursor: null });
  TestBed.configureTestingModule({
    imports: [Transactions],
    providers: [
      provideRouter([]),
      {
        provide: Api,
        useValue: {
          selectedId: () => 'h',
          session: () => ({ households: [{ id: 'h', timeZone: 'UTC' }] }),
          request,
          handleError: async () => 'error',
        },
      },
      { provide: Workspace, useValue: { load: vi.fn() } },
      {
        provide: AccountsService,
        useValue: {
          list: async () => ({
            accounts: [
              { id: 'a', name: 'Cash', status: 'active', currency: 'RSD' },
              { id: 'b', name: 'Bank', status: 'active', currency: 'RSD' },
            ],
          }),
          members: async () => ({ members: [] }),
        },
      },
      { provide: ReservesService, useValue: { list: async () => ({ reserves: [] }) } },
      { provide: CategoriesService, useValue: { list: async () => ({ categories: [] }) } },
    ],
  });
  const fixture = TestBed.createComponent(Transactions);
  await fixture.whenStable();
  const component = fixture.componentInstance as unknown as {
    save(): Promise<void>;
    fieldIssue(): { field: string; message: string } | null;
    form: FormGroup;
  };
  const page = TestbedHarnessEnvironment.loader(fixture);
  const overlays = TestbedHarnessEnvironment.documentRootLoader(fixture);
  const opener = await page.getHarness(MatButtonHarness.with({ text: 'Add transaction' }));
  await opener.click();
  component.form.patchValue({ type: 'transfer', fromAccountId: 'a', toAccountId: 'a' });
  await component.save();
  expect(component.fieldIssue()?.field).toBe('transaction-toAccountId');
  component.form.patchValue({ toAccountId: 'b', debitAmount: '5', creditAmount: '6' });
  await component.save();
  expect(component.fieldIssue()?.field).toBe('transaction-creditAmount');
  expect(request.mock.calls.some(([, method]) => method === 'POST')).toBe(false);

  component.form.markAsDirty();
  await fixture.whenStable();
  const overlay = TestBed.inject(OverlayContainer).getContainerElement();
  const credit = overlay.querySelector<HTMLInputElement>('#transaction-creditAmount')!;
  credit.focus();
  credit.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  const dialog = await overlays.getHarness(MatDialogHarness);
  expect(await dialog.getTitleText()).toBe('Discard this transaction draft?');
  expect(await dialog.getAriaLabelledby()).toBe('discard-transaction-heading');
  expect(document.activeElement?.id).toBe('keep-transaction-draft');
  await (await dialog.getHarness(MatButtonHarness.with({ text: 'Keep editing' }))).click();
  expect(component.form.value.creditAmount).toBe('6');
  expect(document.activeElement).toBe(credit);
  await (await dialog.getHarness(MatButtonHarness.with({ text: 'Cancel' }))).click();
  await (await dialog.getHarness(MatButtonHarness.with({ text: 'Discard draft' }))).click();
  expect(await overlays.hasHarness(MatDialogHarness)).toBe(false);
  expect(await (await opener.host()).isFocused()).toBe(true);
  await opener.click();
  expect(component.form.value.creditAmount).toBe('');
});

it('keeps expense drafts and requires confirmation of a revised reserve split', async () => {
  const { ApiError } = await import('../../core/api');
  let available = '300';
  const request = vi.fn().mockImplementation((path: string, method?: string) => {
    if (method === 'POST')
      return Promise.reject(new ApiError('RESERVE_INSUFFICIENT_FUNDS', 'shortage', 409, available));
    return Promise.resolve({ transactions: [], nextCursor: null });
  });
  TestBed.configureTestingModule({
    imports: [Transactions],
    providers: [
      provideRouter([]),
      {
        provide: Api,
        useValue: {
          selectedId: () => 'h',
          session: () => ({ households: [{ id: 'h', timeZone: 'UTC' }] }),
          request,
          handleError: async () => 'error',
        },
      },
      { provide: Workspace, useValue: { load: vi.fn() } },
      {
        provide: AccountsService,
        useValue: {
          list: async () => ({ accounts: [{ id: 'a', status: 'active', currency: 'RSD' }] }),
          members: async () => ({ members: [] }),
        },
      },
      {
        provide: CategoriesService,
        useValue: {
          list: async () => ({ categories: [{ id: 'c', status: 'active', type: 'expense' }] }),
        },
      },
      {
        provide: ReservesService,
        useValue: {
          list: async () => ({
            reserves: [
              { id: 'r', accountId: 'a', status: 'active', balanceMinor: '1000', currency: 'RSD' },
            ],
          }),
        },
      },
    ],
  });
  const fixture = TestBed.createComponent(Transactions);
  await fixture.whenStable();
  const c = fixture.componentInstance as unknown as {
    create(): void;
    form: FormGroup;
    save(): Promise<void>;
    revisedAllocation(): string | null;
  };
  c.create();
  await fixture.whenStable();
  const overlay = TestBed.inject(OverlayContainer).getContainerElement();
  const disclosure = overlay.querySelector<HTMLButtonElement>('.transaction-optional-toggle')!;
  expect(disclosure.getAttribute('aria-expanded')).toBe('false');

  c.form.patchValue({
    type: 'expense',
    transactionDate: '2026-11-19',
    accountId: 'a',
    categoryId: 'c',
    amount: '5.00',
    reserveId: 'r',
    reserveAmount: '6.00',
    merchant: 'Draft',
  });
  await c.save();
  await fixture.whenStable();
  expect(disclosure.getAttribute('aria-expanded')).toBe('true');
  const reserveAmount = overlay.querySelector<HTMLInputElement>('#transaction-reserveAmount')!;
  expect(reserveAmount.getAttribute('aria-invalid')).toBe('true');
  expect(reserveAmount.getAttribute('aria-describedby')).toBe('transaction-reserveAmount-error');
  expect(request.mock.calls.some(([, method]) => method === 'POST')).toBe(false);

  c.form.controls['reserveAmount'].setValue('4.00');
  disclosure.click();
  await fixture.whenStable();
  expect(disclosure.getAttribute('aria-expanded')).toBe('false');
  const overlays = TestbedHarnessEnvironment.documentRootLoader(fixture);
  const dialog = await overlays.getHarness(MatDialogHarness);
  const save = await dialog.getHarness(MatButtonHarness.with({ text: 'Save' }));
  await save.click();
  expect(disclosure.getAttribute('aria-expanded')).toBe('true');
  const firstAttempt = request.mock.calls.find((call) => call[1] === 'POST');
  expect(firstAttempt?.[2]).toMatchObject({
    reserveFunding: { reserveId: 'r', amountMinor: '400' },
  });
  expect(firstAttempt?.[3]).toEqual({ 'Idempotency-Key': expect.any(String) });
  expect(c.revisedAllocation()).toBe('300');
  expect(c.form.value.merchant).toBe('Draft');
  await save.click();
  const attempts = request.mock.calls.filter((call) => call[1] === 'POST');
  expect(attempts).toHaveLength(2);
  expect(attempts[1][3]).toEqual(firstAttempt?.[3]);
  const revisedButton = Array.from(overlay.querySelectorAll('button')).find((button) =>
    button.textContent?.includes('Use revised allocation'),
  )!;
  revisedButton.focus();
  expect(document.activeElement).toBe(revisedButton);
  // A native button receives a click when activated with the keyboard in a browser.
  revisedButton.click();
  await fixture.whenStable();
  expect(document.activeElement).toBe(reserveAmount);
  expect(revisedButton.isConnected).toBe(false);
  expect(reserveAmount.getAttribute('aria-invalid')).toBe('false');
  expect(c.form.value.reserveAmount).toBe('3.00');
  expect(c.revisedAllocation()).toBeNull();
  expect(request.mock.calls.filter((call) => call[1] === 'POST')).toHaveLength(2);

  available = '0';
  await save.click();
  const zeroButton = Array.from(overlay.querySelectorAll('button')).find((button) =>
    button.textContent?.includes('Use revised allocation'),
  )!;
  zeroButton.focus();
  zeroButton.click();
  await fixture.whenStable();
  expect(document.activeElement).toBe(overlay.querySelector('#transaction-reserveId'));
  expect(overlay.querySelector('#transaction-reserveAmount')).toBeNull();
  expect(zeroButton.isConnected).toBe(false);
  expect(request.mock.calls.filter((call) => call[1] === 'POST')).toHaveLength(3);
});

it('posts a native-currency transaction and retains an existing exchange rate on edit', async () => {
  const row = {
    id: 'tx',
    status: 'posted',
    type: 'income',
    transactionDate: '2026-11-19',
    accountId: 'a',
    categoryId: 'c',
    amountMinor: '500',
    currency: 'EUR',
    version: 2,
    merchant: null,
    note: null,
  };
  const request = vi.fn(async (_path: string, method?: string, body?: object) =>
    method === 'POST' || method === 'PATCH'
      ? { ...row, ...body }
      : { transactions: [], nextCursor: null },
  );
  TestBed.configureTestingModule({
    imports: [Transactions],
    providers: [
      provideRouter([]),
      {
        provide: Api,
        useValue: {
          selectedId: () => 'h',
          session: () => ({ households: [{ id: 'h', timeZone: 'UTC' }] }),
          request,
        },
      },
      { provide: Workspace, useValue: { load: vi.fn() } },
      {
        provide: AccountsService,
        useValue: {
          list: async () => ({
            accounts: [
              { id: 'a', status: 'active', currency: 'EUR' },
              { id: 'b', status: 'active', currency: 'EUR' },
              { id: 'usd', status: 'active', currency: 'USD' },
            ],
          }),
          members: async () => ({ members: [] }),
        },
      },
      {
        provide: CategoriesService,
        useValue: {
          list: async () => ({ categories: [{ id: 'c', status: 'active', type: 'income' }] }),
        },
      },
      { provide: ReservesService, useValue: { list: async () => ({ reserves: [] }) } },
    ],
  });
  const fixture = TestBed.createComponent(Transactions);
  await fixture.whenStable();
  const component = fixture.componentInstance as unknown as {
    create(): void;
    edit(row: object): void;
    form: FormGroup;
    save(): Promise<void>;
  };
  component.create();
  component.form.patchValue({
    type: 'income',
    transactionDate: row.transactionDate,
    accountId: 'a',
    categoryId: 'c',
    amount: '5.00',
    exchangeRateSource: 'Manual',
  });
  await fixture.whenStable();
  const overlay = TestBed.inject(OverlayContainer).getContainerElement();
  const disclosure = overlay.querySelector('.transaction-optional-toggle')!;
  expect(disclosure.getAttribute('aria-expanded')).toBe('false');

  await component.save();
  await fixture.whenStable();
  expect(disclosure.getAttribute('aria-expanded')).toBe('true');
  expect(document.activeElement?.id).toBe('transaction-exchangeRate');
  expect(document.activeElement?.getAttribute('aria-describedby')?.split(' ')).toContain(
    'transaction-exchangeRate-error',
  );
  expect(request.mock.calls.some(([, method]) => method === 'POST')).toBe(false);

  component.form.patchValue({ exchangeRate: '117.5' });
  const disclosureButton = disclosure as HTMLButtonElement;
  disclosureButton.click();
  await fixture.whenStable();
  expect(disclosure.getAttribute('aria-expanded')).toBe('false');
  const select = overlay.querySelector<HTMLSelectElement>('#transaction-accountId')!;
  select.value = 'b';
  select.dispatchEvent(new Event('change', { bubbles: true }));
  await fixture.whenStable();
  expect(component.form.value.exchangeRate).toBe('117.5');
  expect(component.form.value.exchangeRateSource).toBe('Manual');

  select.value = 'usd';
  select.dispatchEvent(new Event('change', { bubbles: true }));
  await fixture.whenStable();
  expect(component.form.value.exchangeRate).toBe('');
  expect(component.form.value.exchangeRateSource).toBe('');
  await component.save();
  await fixture.whenStable();
  expect(request.mock.calls.find(([, method]) => method === 'POST')?.[2]).toMatchObject({
    type: 'income',
    currency: 'USD',
    amountMinor: '500',
    exchangeRate: null,
    exchangeRateSource: null,
  });

  component.edit({ ...row, exchangeRate: '117.5', exchangeRateSource: 'Manual' });
  await fixture.whenStable();
  const element = fixture.nativeElement as HTMLElement;
  expect(element.querySelector<HTMLInputElement>('#transaction-exchangeRate')?.value).toBe('117.5');
  component.form.patchValue({ amount: '6.00' });
  await component.save();
  expect(request.mock.calls.find(([, method]) => method === 'PATCH')?.[2]).toMatchObject({
    amountMinor: '600',
    exchangeRate: '117.5',
    exchangeRateSource: 'Manual',
    version: 2,
  });
});

async function setupExport() {
  const { ApiError } = await import('../../core/api');
  const requestBlob = vi.fn().mockRejectedValue(new ApiError('EXPORT_TOO_LARGE', 'large', 413));
  const request = vi.fn().mockResolvedValue({ transactions: [], nextCursor: null });
  TestBed.configureTestingModule({
    imports: [Transactions],
    providers: [
      provideRouter([]),
      {
        provide: Api,
        useValue: {
          selectedId: () => 'h',
          session: () => ({ households: [{ id: 'h', timeZone: 'UTC' }] }),
          request,
          requestBlob,
          handleError: async () => 'error',
        },
      },
      { provide: Workspace, useValue: { load: vi.fn() } },
      {
        provide: AccountsService,
        useValue: { list: async () => ({ accounts: [] }), members: async () => ({ members: [] }) },
      },
      { provide: CategoriesService, useValue: { list: async () => ({ categories: [] }) } },
      { provide: ReservesService, useValue: { list: async () => ({ reserves: [] }) } },
    ],
  });
  const fixture = TestBed.createComponent(Transactions);
  await fixture.whenStable();
  const c = fixture.componentInstance as unknown as {
    filters: FormGroup;
    load(): Promise<void>;
    exportCsv(): Promise<void>;
    exportError(): string;
    resetFilters(search: HTMLInputElement): void;
  };
  return { c, requestBlob, request, fixture };
}

it('updates journal and detail calendar dates when the language changes', async () => {
  const { fixture } = await setupExport();
  const row = {
    id: 'date',
    transactionDate: '2026-08-10',
    type: 'expense',
    status: 'posted',
    merchant: 'Shop',
    amountMinor: '100',
    currency: 'RSD',
  };
  const component = fixture.componentInstance as unknown as {
    rows: { set(value: unknown[]): void };
    selected: { set(value: unknown): void };
  };
  component.rows.set([row]);
  component.selected.set(row);
  const i18n = TestBed.inject(Localization);
  for (const [language, locale] of [
    ['en', 'en-US'],
    ['ru', 'ru-RU'],
    ['sr', 'sr-Latn-RS'],
  ] as const) {
    const expected = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(
      new Date(2026, 7, 10),
    );
    i18n.language.set(language);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.transaction-row').textContent).toContain(expected);
    expect(fixture.nativeElement.querySelector('.detail').textContent).toContain(expected);
  }
  expect(row.transactionDate).toBe('2026-08-10');
});

it('keeps export focused during a failed request and allows retry', async () => {
  const { ApiError } = await import('../../core/api');
  const { fixture, requestBlob } = await setupExport();
  let reject!: (error: Error) => void;
  requestBlob.mockImplementationOnce(
    () =>
      new Promise<Blob>((_, fail) => {
        reject = fail;
      }),
  );
  fixture.detectChanges();
  const button = Array.from(
    fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>,
  ).find((element) => element.textContent?.includes('Export CSV'))!;
  button.focus();
  button.click();
  fixture.detectChanges();
  expect(document.activeElement).toBe(button);
  expect(button.disabled).toBe(false);
  expect(button.getAttribute('aria-disabled')).toBe('true');
  button.click();
  expect(requestBlob).toHaveBeenCalledOnce();
  reject(new ApiError('EXPORT_TOO_LARGE', 'large', 413));
  await fixture.whenStable();
  fixture.detectChanges();
  expect(document.activeElement).toBe(button);
  expect(button.getAttribute('aria-disabled')).toBeNull();
  expect(fixture.nativeElement.querySelector('[role=alert]')?.textContent).toContain(
    'Narrow the filters',
  );
  button.click();
  expect(requestBlob).toHaveBeenCalledTimes(2);
});

it('exports applied filters without pagination and shows an actionable size error', async () => {
  const { c, requestBlob } = await setupExport();
  c.filters.patchValue({ search: ' 100%_ ' });
  await c.load();
  c.filters.patchValue({ search: 'draft' });
  await c.exportCsv();
  expect(requestBlob).toHaveBeenCalledWith('/households/h/transactions/export?search=100%25_');
  expect(c.exportError()).toContain('Narrow the filters');
  requestBlob.mockResolvedValueOnce(new Blob(['<html>'], { type: 'text/html' }));
  const retry = c.exportCsv();
  expect(c.exportError()).toContain('Narrow the filters');
  await retry;
  expect(c.exportError()).toContain('not a CSV file');
});

it('clears the error after a successful export retry', async () => {
  const { c, requestBlob } = await setupExport();
  await c.exportCsv();
  requestBlob.mockResolvedValueOnce(new Blob(['data'], { type: 'text/csv' }));
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  vi.stubGlobal(
    'URL',
    class extends URL {
      static override createObjectURL = () => 'blob:transactions';
      static override revokeObjectURL = vi.fn();
    },
  );
  try {
    await c.exportCsv();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(click).toHaveBeenCalledOnce();
    expect(c.exportError()).toBe('');
  } finally {
    click.mockRestore();
    vi.unstubAllGlobals();
  }
});

it('clears export errors on changed applied filters or reset, including draft-only resets', async () => {
  const { c } = await setupExport();
  await c.exportCsv();
  c.filters.patchValue({ search: 'Shop' });
  expect(c.exportError()).toContain('Narrow the filters');
  await c.load();
  expect(c.exportError()).toBe('');
  await c.exportCsv();
  c.filters.patchValue({ search: ' Shop ' });
  await c.load();
  expect(c.exportError()).toContain('Narrow the filters');
  const search = document.createElement('input');
  c.resetFilters(search);
  expect(c.exportError()).toBe('');
  await c.exportCsv();
  c.filters.patchValue({ search: 'draft' });
  c.resetFilters(search);
  expect(c.exportError()).toBe('');
});

it('ignores late export failures after a filter change or reset', async () => {
  const { c, requestBlob } = await setupExport();
  const pending = c.exportCsv();
  c.filters.patchValue({ search: 'Shop' });
  await c.load();
  await pending;
  expect(c.exportError()).toBe('');

  requestBlob.mockResolvedValueOnce(new Blob(['<html>'], { type: 'text/html' }));
  const invalid = c.exportCsv();
  c.resetFilters(document.createElement('input'));
  await invalid;
  expect(c.exportError()).toBe('');
});

it('does not download an export that resolves after a household switch', async () => {
  const { signal } = await import('@angular/core');
  const selectedId = signal('first');
  let resolveExport!: (value: Blob) => void;
  const requestBlob = vi.fn().mockImplementation(
    () =>
      new Promise<Blob>((resolve) => {
        resolveExport = resolve;
      }),
  );
  TestBed.configureTestingModule({
    imports: [Transactions],
    providers: [
      provideRouter([]),
      {
        provide: Api,
        useValue: {
          selectedId,
          session: () => ({ households: [] }),
          request: vi.fn().mockResolvedValue({ transactions: [], nextCursor: null }),
          requestBlob,
          handleError: async () => 'error',
        },
      },
      { provide: Workspace, useValue: { load: vi.fn() } },
      {
        provide: AccountsService,
        useValue: { list: async () => ({ accounts: [] }), members: async () => ({ members: [] }) },
      },
      { provide: CategoriesService, useValue: { list: async () => ({ categories: [] }) } },
      { provide: ReservesService, useValue: { list: async () => ({ reserves: [] }) } },
    ],
  });
  const fixture = TestBed.createComponent(Transactions);
  await fixture.whenStable();
  const c = fixture.componentInstance as unknown as {
    exportCsv(): Promise<void>;
    exporting(): boolean;
  };
  const pending = c.exportCsv();
  selectedId.set('second');
  TestBed.tick();
  resolveExport(new Blob(['old']));
  await pending;
  expect(c.exporting()).toBe(false);
  expect(fixture.nativeElement.querySelector('a[download]')).toBeNull();
});

it('shows the complete selected category and keeps its id when selection changes', async () => {
  const names = [`${'a'.repeat(72)}1`, `${'a'.repeat(72)}2`];
  TestBed.configureTestingModule({
    imports: [Transactions],
    providers: [
      provideRouter([]),
      {
        provide: Api,
        useValue: {
          selectedId: () => 'h',
          session: () => ({ households: [{ id: 'h', timeZone: 'UTC' }] }),
          request: async () => ({ transactions: [], nextCursor: null }),
          handleError: async () => 'error',
        },
      },
      { provide: Workspace, useValue: { load: vi.fn() } },
      {
        provide: AccountsService,
        useValue: {
          list: async () => ({ accounts: [{ id: 'a', status: 'active', currency: 'RSD' }] }),
          members: async () => ({ members: [] }),
        },
      },
      { provide: ReservesService, useValue: { list: async () => ({ reserves: [] }) } },
      {
        provide: CategoriesService,
        useValue: {
          list: async () => ({
            categories: names.map((name, i) => ({
              id: `c${i}`,
              name,
              status: 'active',
              type: 'expense',
            })),
          }),
        },
      },
    ],
  });
  const fixture = TestBed.createComponent(Transactions);
  await fixture.whenStable();
  const component = fixture.componentInstance as unknown as { create(): void; form: FormGroup };
  component.create();
  await fixture.whenStable();
  const overlay = TestBed.inject(OverlayContainer).getContainerElement();
  const select = overlay.querySelector<HTMLSelectElement>('#transaction-categoryId')!;
  for (let i = 0; i < names.length; i++) {
    select.value = `c${i}`;
    select.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(component.form.value.categoryId).toBe(`c${i}`);
    expect(overlay.querySelector('.selected-category')?.textContent?.trim()).toBe(names[i]);
  }
});

it('shows signed posted amounts in the list and details while preserving transfer legs', async () => {
  const base = {
    transactionDate: '2026-11-01',
    status: 'posted',
    version: 1,
    authorMemberId: 'm',
    note: null,
  };
  const rows = [
    {
      ...base,
      id: 'expense',
      merchant: 'Expense',
      type: 'expense',
      amountMinor: '9876543210',
      currency: 'RSD',
    },
    {
      ...base,
      id: 'income',
      merchant: 'Income',
      type: 'income',
      amountMinor: '120345',
      currency: 'EUR',
    },
    {
      ...base,
      id: 'refund',
      merchant: 'Refund',
      type: 'refund',
      amountMinor: '123',
      currency: 'EUR',
    },
    { ...base, id: 'fee', merchant: 'Fee', type: 'fee', amountMinor: '99', currency: 'RSD' },
    {
      ...base,
      id: 'transfer',
      merchant: 'Transfer',
      type: 'transfer',
      debitAmountMinor: '120345',
      debitCurrency: 'EUR',
      creditAmountMinor: '14000000',
      creditCurrency: 'RSD',
    },
    {
      ...base,
      id: 'void',
      merchant: 'Void',
      type: 'expense',
      status: 'void',
      amountMinor: '100',
      currency: 'RSD',
    },
  ];
  const request = vi.fn().mockImplementation((path: string) => {
    const row = rows.find((item) => path.endsWith(`/${item.id}`));
    return Promise.resolve(row ?? { transactions: rows, nextCursor: null });
  });
  TestBed.configureTestingModule({
    imports: [Transactions],
    providers: [
      provideRouter([]),
      {
        provide: Api,
        useValue: {
          selectedId: () => 'h',
          session: () => ({ households: [{ id: 'h', timeZone: 'UTC', memberId: 'm' }] }),
          request,
          handleError: async () => 'error',
        },
      },
      { provide: Workspace, useValue: { load: vi.fn() } },
      {
        provide: AccountsService,
        useValue: { list: async () => ({ accounts: [] }), members: async () => ({ members: [] }) },
      },
      { provide: ReservesService, useValue: { list: async () => ({ reserves: [] }) } },
      { provide: CategoriesService, useValue: { list: async () => ({ categories: [] }) } },
    ],
  });
  const fixture = TestBed.createComponent(Transactions);
  await fixture.whenStable();
  await vi.waitFor(() => {
    expect(fixture.nativeElement.querySelectorAll('.transaction-row')).toHaveLength(rows.length);
  });
  const expected = [
    '−98,765,432.10 RSD',
    '+1,203.45 EUR',
    '+1.23 EUR',
    '−0.99 RSD',
    '1,203.45 EUR → 140,000.00 RSD',
    '1.00 RSD',
  ];
  const rendered = fixture.nativeElement.querySelectorAll(
    '.transaction-row',
  ) as NodeListOf<HTMLElement>;
  expect(Array.from(rendered, (row) => row.querySelector('strong')?.textContent?.trim())).toEqual(
    expected,
  );
  for (let i = 0; i < rows.length; i++) {
    rendered[i].querySelector('button')!.click();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.detail').textContent).toContain(expected[i]);
  }
});

it('protects an inline edit draft on close and restores focus after either choice', async () => {
  const row = {
    id: 'one',
    type: 'expense',
    transactionDate: '2026-11-01',
    status: 'posted',
    version: 1,
    authorMemberId: 'm',
    merchant: 'Shop',
    note: null,
  };
  const request = vi
    .fn()
    .mockImplementation((path: string) =>
      Promise.resolve(path.endsWith('/one') ? row : { transactions: [], nextCursor: null }),
    );
  TestBed.configureTestingModule({
    imports: [Transactions],
    providers: [
      provideRouter([]),
      {
        provide: Api,
        useValue: {
          selectedId: () => 'h',
          session: () => ({ households: [{ id: 'h', timeZone: 'UTC' }] }),
          request,
          handleError: async () => 'error',
        },
      },
      { provide: Workspace, useValue: { load: vi.fn() } },
      {
        provide: AccountsService,
        useValue: {
          list: async () => ({ accounts: [] }),
          members: async () => ({ members: [] }),
        },
      },
      { provide: ReservesService, useValue: { list: async () => ({ reserves: [] }) } },
      { provide: CategoriesService, useValue: { list: async () => ({ categories: [] }) } },
    ],
  });
  const fixture = TestBed.createComponent(Transactions);
  await fixture.whenStable();
  const component = fixture.componentInstance as unknown as { edit(transaction: typeof row): void };
  component.edit(row);
  await fixture.whenStable();
  const page = fixture.nativeElement as HTMLElement;
  const note = page.querySelector<HTMLTextAreaElement>('[formControlName="note"]')!;
  note.value = 'Draft note';
  note.dispatchEvent(new Event('input', { bubbles: true }));
  await fixture.whenStable();
  const close = Array.from(page.querySelectorAll('button')).find(
    (b) => b.textContent?.trim() === 'Close',
  )!;
  close.focus();
  close.click();
  await fixture.whenStable();
  expect(document.activeElement?.id).toBe('keep-edit-draft');
  page.querySelector<HTMLButtonElement>('#keep-edit-draft')!.click();
  await fixture.whenStable();
  expect(note.value).toBe('Draft note');
  expect(document.activeElement).toBe(close);
  close.click();
  await fixture.whenStable();
  Array.from(page.querySelectorAll('button'))
    .find((b) => b.textContent?.trim() === 'Discard draft')!
    .click();
  await fixture.whenStable();
  expect(page.querySelector('.detail h2')?.textContent).toContain('Transaction details');
  expect(document.activeElement).toBe(page.querySelector('#edit-transaction'));
  expect(request.mock.calls.some(([, method]) => method === 'PATCH')).toBe(false);
  component.edit(row);
  await fixture.whenStable();
  expect(page.querySelector<HTMLTextAreaElement>('[formControlName="note"]')!.value).toBe('');
  const cleanClose = Array.from(page.querySelectorAll('button')).find(
    (button) => button.textContent?.trim() === 'Close',
  )!;
  cleanClose.focus();
  cleanClose.click();
  await fixture.whenStable();
  expect(page.querySelector('#keep-edit-draft')).toBeNull();
  expect(document.activeElement).toBe(page.querySelector('#edit-transaction'));
  expect(request.mock.calls.some(([, method]) => method === 'PATCH')).toBe(false);
});

it('returns focus to the originating row or the list search when details close', async () => {
  const rows = Array.from({ length: 50 }, (_, i) => ({
    id: String(i),
    type: 'expense',
    transactionDate: '2026-11-01',
    status: 'posted',
    version: 1,
    authorMemberId: 'm',
    merchant: `Shop ${i}`,
    note: null,
  }));
  TestBed.configureTestingModule({
    imports: [Transactions],
    providers: [
      provideRouter([]),
      {
        provide: Api,
        useValue: {
          selectedId: () => 'h',
          session: () => ({ households: [{ id: 'h', timeZone: 'UTC' }] }),
          request: async (path: string) =>
            path.endsWith('/0') ? rows[0] : { transactions: rows, nextCursor: null },
          handleError: async () => 'error',
        },
      },
      { provide: Workspace, useValue: { load: vi.fn() } },
      {
        provide: AccountsService,
        useValue: { list: async () => ({ accounts: [] }), members: async () => ({ members: [] }) },
      },
      { provide: ReservesService, useValue: { list: async () => ({ reserves: [] }) } },
      { provide: CategoriesService, useValue: { list: async () => ({ categories: [] }) } },
    ],
  });
  const fixture = TestBed.createComponent(Transactions);
  await fixture.whenStable();
  await (fixture.componentInstance as unknown as { load(): Promise<void> }).load();
  await fixture.whenStable();
  const page = fixture.nativeElement as HTMLElement;
  const rowButton = page.querySelector<HTMLButtonElement>('.row-link')!;
  const scroll = vi.fn();
  rowButton.scrollIntoView = scroll;
  rowButton.focus();
  rowButton.click();
  await fixture.whenStable();
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  expect(document.activeElement).toBe(page.querySelector('.detail h2'));
  page.querySelector<HTMLButtonElement>('.detail-head button')!.click();
  await fixture.whenStable();
  expect(document.activeElement).toBe(rowButton);
  expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });

  rowButton.click();
  await fixture.whenStable();
  rowButton.remove();
  const search = page.querySelector<HTMLInputElement>('[formControlName="search"]')!;
  search.scrollIntoView = vi.fn();
  page.querySelector<HTMLButtonElement>('.detail-head button')!.click();
  await fixture.whenStable();
  expect(document.activeElement).toBe(search);
  expect(search.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
});

it('validates and serializes localized exchange rates without losing precision', async () => {
  const request = vi.fn(async (_path: string, method?: string, _body?: object) =>
    method === 'POST' ? {} : { transactions: [], nextCursor: null },
  );
  TestBed.configureTestingModule({
    imports: [Transactions],
    providers: [
      provideRouter([]),
      {
        provide: Api,
        useValue: {
          selectedId: () => 'h',
          session: () => ({ households: [{ id: 'h', timeZone: 'UTC' }] }),
          request,
        },
      },
      { provide: Workspace, useValue: { load: vi.fn() } },
      {
        provide: AccountsService,
        useValue: {
          list: async () => ({
            accounts: [
              { id: 'a', status: 'active', currency: 'EUR' },
              { id: 'b', status: 'active', currency: 'USD' },
            ],
          }),
          members: async () => ({ members: [] }),
        },
      },
      {
        provide: CategoriesService,
        useValue: {
          list: async () => ({ categories: [{ id: 'c', status: 'active', type: 'expense' }] }),
        },
      },
      { provide: ReservesService, useValue: { list: async () => ({ reserves: [] }) } },
    ],
  });
  const fixture = TestBed.createComponent(Transactions);
  await fixture.whenStable();
  const component = fixture.componentInstance as unknown as {
    create(): void;
    form: FormGroup;
    save(): Promise<void>;
  };
  const localization = TestBed.inject(Localization);
  localization.set('ru');
  component.create();
  component.form.patchValue({
    type: 'expense',
    transactionDate: '2026-11-19',
    accountId: 'a',
    categoryId: 'c',
    amount: '5',
    exchangeRateSource: 'Manual',
  });
  for (const value of ['0', '1,2,3', '1e2', '1'.repeat(81)]) {
    component.form.patchValue({ exchangeRate: value });
    await component.save();
    await fixture.whenStable();
    const input = TestBed.inject(OverlayContainer)
      .getContainerElement()
      .querySelector<HTMLInputElement>('#transaction-exchangeRate')!;
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toContain('transaction-exchangeRate-error');
    expect(document.getElementById('transaction-exchangeRate-error')?.textContent).toContain(
      'курс',
    );
  }
  expect(request.mock.calls.some(([, method]) => method === 'POST')).toBe(false);
  component.form.patchValue({ exchangeRate: ' 120,120000000000000001 ' });
  await component.save();
  expect(request.mock.calls.find(([, method]) => method === 'POST')?.[2]).toMatchObject({
    exchangeRate: '120.120000000000000001',
  });

  localization.set('sr');
  component.create();
  component.form.patchValue({
    type: 'transfer',
    transactionDate: '2026-11-19',
    fromAccountId: 'a',
    toAccountId: 'b',
    debitAmount: '5',
    creditAmount: '5',
    feeAmount: '1',
    feeCategoryId: 'c',
    feeRate: '0,00',
    feeRateSource: 'Manual',
  });
  await component.save();
  await fixture.whenStable();
  const feeInput = TestBed.inject(OverlayContainer)
    .getContainerElement()
    .querySelector<HTMLInputElement>('#transaction-feeRate')!;
  expect(feeInput.getAttribute('aria-invalid')).toBe('true');
  expect(feeInput.getAttribute('aria-describedby')).toContain('transaction-feeRate-error');
  expect(document.getElementById('transaction-feeRate-error')?.textContent).toContain('kurs');
  component.form.patchValue({ feeRate: '120,12' });
  await component.save();
  expect(request.mock.calls.filter(([, method]) => method === 'POST').at(-1)?.[2]).toMatchObject({
    fee: { exchangeRate: '120.12' },
  });
  localization.set('en');
});
