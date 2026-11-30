// jsdom does not implement native dialog methods.
HTMLDialogElement.prototype.showModal ??= function () {
  this.setAttribute('open', '');
};
HTMLDialogElement.prototype.close ??= function () {
  this.removeAttribute('open');
};
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { Transactions } from './transactions';
import { Api } from '../../core/api';
import { Workspace } from '../../core/workspace';
import { AccountsService } from '../accounts/accounts.service';
import { ReservesService } from '../reserves/reserves.service';
import { CategoriesService } from '../categories/categories.service';
import { FormGroup } from '@angular/forms';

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
    create(): void;
    save(): Promise<void>;
    cancelCreate(event?: Event, force?: boolean): void;
    keepEditing(): void;
    discardPrompt(): boolean;
    fieldIssue(): { field: string; message: string } | null;
    form: FormGroup;
  };
  component.create();
  component.form.patchValue({ type: 'transfer', fromAccountId: 'a', toAccountId: 'a' });
  await component.save();
  expect(component.fieldIssue()?.field).toBe('transaction-toAccountId');
  component.form.patchValue({ toAccountId: 'b', debitAmount: '5', creditAmount: '6' });
  await component.save();
  expect(component.fieldIssue()?.field).toBe('transaction-creditAmount');
  expect(request.mock.calls.some(([, method]) => method === 'POST')).toBe(false);

  component.form.markAsDirty();
  component.cancelCreate(new Event('cancel', { cancelable: true }));
  expect(component.discardPrompt()).toBe(true);
  component.keepEditing();
  expect(component.form.value.creditAmount).toBe('6');
  component.cancelCreate();
  component.cancelCreate(undefined, true);
  component.create();
  expect(component.form.value.creditAmount).toBe('');
});

it('keeps expense drafts and requires confirmation of a revised reserve split', async () => {
  const { ApiError } = await import('../../core/api');
  const request = vi.fn().mockImplementation((path: string, method?: string) => {
    if (method === 'POST')
      return Promise.reject(new ApiError('RESERVE_INSUFFICIENT_FUNDS', 'shortage', 409, '250'));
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
    useRevisedAllocation(): void;
    revisedAllocation(): string | null;
  };
  c.create();
  await fixture.whenStable();
  const disclosure = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
    '.transaction-optional-toggle',
  )!;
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
  const reserveAmount = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(
    '#transaction-reserveAmount',
  )!;
  expect(reserveAmount.getAttribute('aria-invalid')).toBe('true');
  expect(request.mock.calls.some(([, method]) => method === 'POST')).toBe(false);

  c.form.controls['reserveAmount'].setValue('4.00');
  disclosure.click();
  await fixture.whenStable();
  expect(disclosure.getAttribute('aria-expanded')).toBe('false');
  await c.save();
  await fixture.whenStable();
  expect(disclosure.getAttribute('aria-expanded')).toBe('true');
  expect(request.mock.calls.find((call) => call[1] === 'POST')?.[2]).toMatchObject({
    reserveFunding: { reserveId: 'r', amountMinor: '400' },
  });
  expect(c.revisedAllocation()).toBe('250');
  expect(c.form.value.merchant).toBe('Draft');
  c.useRevisedAllocation();
  await fixture.whenStable();
  expect(reserveAmount.getAttribute('aria-invalid')).toBeNull();
  expect(c.form.value.reserveAmount).toBe('2.50');
  expect(c.revisedAllocation()).toBeNull();
  expect(request.mock.calls.filter((call) => call[1] === 'POST')).toHaveLength(1);
});

it('exports applied filters without pagination and shows an actionable size error', async () => {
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
  };
  c.filters.patchValue({ search: ' 100%_ ' });
  await c.load();
  c.filters.patchValue({ search: 'draft' });
  await c.exportCsv();
  expect(requestBlob).toHaveBeenCalledWith('/households/h/transactions/export?search=100%25_');
  expect(c.exportError()).toContain('Narrow the filters');
  requestBlob.mockResolvedValueOnce(new Blob(['<html>'], {type:'text/html'}));
  await c.exportCsv();
  expect(c.exportError()).toContain('not a CSV file');
});

it('does not download an export that resolves after a household switch', async () => {
  const { signal } = await import('@angular/core');
  const selectedId = signal('first');
  let resolveExport!: (value: Blob) => void;
  const requestBlob = vi.fn().mockImplementation(() => new Promise<Blob>((resolve) => { resolveExport = resolve; }));
  TestBed.configureTestingModule({ imports:[Transactions], providers:[provideRouter([]),
    { provide:Api, useValue:{ selectedId, session:()=>({households:[]}), request:vi.fn().mockResolvedValue({transactions:[],nextCursor:null}), requestBlob, handleError:async()=> 'error' } },
    { provide:Workspace, useValue:{load:vi.fn()} },
    { provide:AccountsService, useValue:{list:async()=>({accounts:[]}),members:async()=>({members:[]})} },
    { provide:CategoriesService, useValue:{list:async()=>({categories:[]})} },
    { provide:ReservesService, useValue:{list:async()=>({reserves:[]})} },
  ] });
  const fixture=TestBed.createComponent(Transactions); await fixture.whenStable();
  const c=fixture.componentInstance as unknown as {exportCsv():Promise<void>; exporting():boolean};
  const pending=c.exportCsv(); selectedId.set('second'); TestBed.tick(); resolveExport(new Blob(['old'])); await pending;
  expect(c.exporting()).toBe(false); expect(fixture.nativeElement.querySelector('a[download]')).toBeNull();
});
