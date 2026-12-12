import { OverlayContainer } from '@angular/cdk/overlay';
import { TestbedHarnessEnvironment } from '@angular/cdk/testing/testbed';
import { TestBed } from '@angular/core/testing';
import { MatButtonHarness } from '@angular/material/button/testing';
import { MATERIAL_ANIMATIONS } from '@angular/material/core';
import { MatDialogHarness } from '@angular/material/dialog/testing';
import { MatInputHarness, MatNativeSelectHarness } from '@angular/material/input/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { Accounts } from './accounts';
import { AccountsService } from './accounts.service';
import type { Account, Movement, MovementPage } from './account.model';
import { Api, ApiError } from '../../core/api';
import { Workspace } from '../../core/workspace';
import { Localization } from '../../core/i18n/localization';

beforeEach(() => localStorage.setItem('family-finance-language', 'en'));
afterEach(() => localStorage.removeItem('family-finance-language'));

const household = (id: string) => ({
  id,
  name: id,
  baseCurrency: 'RSD',
  timeZone: 'Europe/Belgrade',
  role: 'owner' as const,
  memberId: id + '-member',
});
const account = (id: string, name: string): Account => ({
  id,
  name,
  type: 'cash',
  currency: 'RSD',
  ownerMemberId: null,
  designation: 'personal',
  status: 'active',
  version: 1,
  currencyLocked: false,
  balanceMinor: '0',
  reservedMinor: '0',
  availableMinor: '0',
  createdAt: '2026-01-01',
  updatedAt: '2026-01-01',
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
async function setup(list: (h: string) => Promise<{ accounts: Account[] }>) {
  const service = {
    list: vi.fn(list),
    members: vi.fn().mockResolvedValue({ members: [], invitations: [] }),
    create: vi.fn(),
    get: vi.fn(),
    movements: vi.fn(),
    update: vi.fn(),
    adjust: vi.fn(),
  };
  const load = vi.fn().mockResolvedValue(undefined);
  TestBed.configureTestingModule({
    imports: [Accounts],
    providers: [
      provideRouter([]),
      { provide: MATERIAL_ANIMATIONS, useValue: { animationsDisabled: true } },
      { provide: AccountsService, useValue: service },
      { provide: Workspace, useValue: { load } },
    ],
  });
  const api = TestBed.inject(Api);
  api.session.set({
    user: { email: 'fixture@example.invalid' },
    households: [household('one'), household('two')],
  });
  api.selectedId.set('one');
  const fixture = TestBed.createComponent(Accounts);
  await fixture.whenStable();
  return {
    api,
    fixture,
    service,
    load,
    element: fixture.nativeElement as HTMLElement,
    overlay: TestBed.inject(OverlayContainer).getContainerElement(),
  };
}
describe('account household boundaries', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
  it('returns focus to the account row when details close', async () => {
    const cash = account('cash', 'Cash');
    const bank = account('bank', 'Bank');
    const { fixture, element, service } = await setup(async () => ({ accounts: [cash, bank] }));
    service.get.mockResolvedValue(bank);
    service.movements.mockResolvedValue({ movements: [], nextCursor: null });
    await vi.waitFor(() =>
      expect(element.querySelector('[aria-label="View Bank"]')).not.toBeNull(),
    );
    const opener = element.querySelector<HTMLButtonElement>('[aria-label="View Bank"]')!;
    opener.focus();
    opener.click();
    await fixture.whenStable();
    const close = [...element.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Close details',
    )!;
    close.focus();
    close.click();
    await fixture.whenStable();
    expect(document.activeElement).toBe(opener);
    expect(element.querySelector('#detail-heading')).toBeNull();
  });

  it('returns focus to a nearby row when the opening row is filtered out', async () => {
    const cash = account('cash', 'Cash');
    const archived: Account = { ...account('bank', 'Bank'), status: 'archived' };
    const { fixture, element, service } = await setup(async () => ({ accounts: [cash, archived] }));
    service.get.mockResolvedValue(cash);
    service.movements.mockResolvedValue({ movements: [], nextCursor: null });
    await vi.waitFor(() =>
      expect(element.querySelector('[aria-label="View Cash"]')).not.toBeNull(),
    );
    element.querySelector<HTMLButtonElement>('[aria-label="View Cash"]')!.click();
    await fixture.whenStable();
    const filter = element.querySelector<HTMLSelectElement>('select')!;
    filter.value = 'archived';
    filter.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(element.querySelector('[aria-label="View Cash"]')).toBeNull();
    const close = [...element.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Close details',
    )!;
    close.focus();
    close.click();
    await fixture.whenStable();
    expect(document.activeElement).toBe(element.querySelector('[aria-label="View Bank"]'));
  });

  it('returns focus to the status filter when no account row remains', async () => {
    const cash = account('cash', 'Cash');
    const { fixture, element, service } = await setup(async () => ({ accounts: [cash] }));
    service.get.mockResolvedValue(cash);
    service.movements.mockResolvedValue({ movements: [], nextCursor: null });
    await vi.waitFor(() =>
      expect(element.querySelector('[aria-label="View Cash"]')).not.toBeNull(),
    );
    element.querySelector<HTMLButtonElement>('[aria-label="View Cash"]')!.click();
    await fixture.whenStable();
    const filter = element.querySelector<HTMLSelectElement>('select')!;
    filter.value = 'archived';
    filter.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(element.querySelector('[aria-label="View Cash"]')).toBeNull();
    const close = [...element.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Close details',
    )!;
    close.focus();
    close.click();
    await fixture.whenStable();
    expect(document.activeElement).toBe(filter);
  });
  it('retries the failed continuation without replacing rows and retains history focus', async () => {
    const cash = account('cash', 'Cash');
    const { api, fixture, element, service } = await setup(async () => ({ accounts: [cash] }));
    vi.spyOn(api, 'handleError').mockResolvedValue('Service unavailable');
    const movements: Movement[] = Array.from({ length: 52 }, (_, index) => ({
      id: `movement-${index}`,
      type: 'adjustment',
      movementDate: '2026-01-01',
      amountMinor: String(index + 1),
      currency: 'RSD',
      transactionId: null,
      createdAt: '2026-01-01',
    }));
    const retry = deferred<MovementPage>();
    service.get.mockResolvedValue(cash);
    service.movements
      .mockResolvedValueOnce({ movements: movements.slice(0, 50), nextCursor: 'original-cursor' })
      .mockRejectedValueOnce(new Error('503'))
      .mockReturnValueOnce(retry.promise);
    const button = (text: string) =>
      Array.from(element.querySelectorAll('button')).find((b) => b.textContent?.trim() === text)!;
    await (
      await TestbedHarnessEnvironment.loader(fixture).getHarness(
        MatButtonHarness.with({ text: 'Cash' }),
      )
    ).click();
    await fixture.whenStable();
    const originalRows = Array.from(element.querySelectorAll('.movement'));
    const originalText = originalRows.map((row) => row.textContent);
    const more = button('Load more history');
    more.focus();
    more.click();
    await fixture.whenStable();
    const heading = element.querySelector('h3[tabindex="-1"]');
    expect(document.activeElement).toBe(heading);
    expect(Array.from(element.querySelectorAll('.movement'))).toEqual(originalRows);
    expect(button('Load more history')).toBeUndefined();
    const retryButton = button('Retry history');
    retryButton.focus();
    retryButton.click();
    await fixture.whenStable();
    expect(document.activeElement).toBe(heading);
    expect(element.querySelectorAll('.movement')).toHaveLength(50);
    expect(service.movements.mock.calls).toEqual([
      ['one', cash.id],
      ['one', cash.id, 'original-cursor'],
      ['one', cash.id, 'original-cursor'],
    ]);
    retry.resolve({ movements: movements.slice(50), nextCursor: null });
    await retry.promise;
    await fixture.whenStable();
    const allRows = Array.from(element.querySelectorAll('.movement'));
    expect(allRows).toHaveLength(52);
    expect(allRows.slice(0, 50)).toEqual(originalRows);
    expect(allRows.slice(0, 50).map((row) => row.textContent)).toEqual(originalText);
    expect(new Set(allRows.map((row) => row.textContent)).size).toBe(52);
    expect(document.activeElement).toBe(heading);
    expect(button('Retry history')).toBeUndefined();
    expect(button('Load more history')).toBeUndefined();
    expect(service.get).toHaveBeenCalledTimes(1);
  });

  it('ignores a late retry result after opening another account without stealing focus', async () => {
    const cash = account('cash', 'Cash');
    const bank = account('bank', 'Bank');
    const { api, fixture, element, service } = await setup(async () => ({
      accounts: [cash, bank],
    }));
    vi.spyOn(api, 'handleError').mockResolvedValue('Service unavailable');
    const pending = deferred<MovementPage>();
    service.get.mockImplementation(async (_household, id) => (id === cash.id ? cash : bank));
    service.movements
      .mockResolvedValueOnce({ movements: [], nextCursor: 'cash-cursor' })
      .mockRejectedValueOnce(new Error('503'))
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ movements: [], nextCursor: null });
    const click = (text: string) =>
      Array.from(element.querySelectorAll('button'))
        .find((button) => button.textContent?.trim() === text)!
        .click();
    await (
      await TestbedHarnessEnvironment.loader(fixture).getHarness(
        MatButtonHarness.with({ text: 'Cash' }),
      )
    ).click();
    await fixture.whenStable();
    click('Load more history');
    await fixture.whenStable();
    click('Retry history');
    await fixture.whenStable();
    click('Bank');
    await fixture.whenStable();
    const add = element.querySelector<HTMLButtonElement>('.pagehead button')!;
    add.focus();
    pending.resolve({
      movements: [
        {
          id: 'stale',
          type: 'adjustment',
          movementDate: '2026-01-01',
          amountMinor: '123',
          currency: 'RSD',
          transactionId: null,
          createdAt: '2026-01-01',
        },
      ],
      nextCursor: 'stale-cursor',
    });
    await pending.promise;
    await fixture.whenStable();
    expect(element.querySelector('#detail-heading')?.textContent).toBe('Bank');
    expect(element.querySelectorAll('.movement')).toHaveLength(0);
    expect(element.textContent).not.toContain('Load more history');
    expect(document.activeElement).toBe(add);
  });

  it('retries an initial history failure from the first page', async () => {
    const cash = account('cash', 'Cash');
    const { api, fixture, element, service } = await setup(async () => ({ accounts: [cash] }));
    vi.spyOn(api, 'handleError').mockResolvedValue('Service unavailable');
    service.get.mockResolvedValue(cash);
    service.movements.mockRejectedValueOnce(new Error('503')).mockResolvedValueOnce({
      movements: [],
      nextCursor: null,
    });
    const click = (text: string) =>
      Array.from(element.querySelectorAll('button'))
        .find((button) => button.textContent?.trim() === text)!
        .click();
    await (
      await TestbedHarnessEnvironment.loader(fixture).getHarness(
        MatButtonHarness.with({ text: 'Cash' }),
      )
    ).click();
    await fixture.whenStable();
    click('Retry history');
    await fixture.whenStable();
    expect(service.movements.mock.calls).toEqual([
      ['one', cash.id],
      ['one', cash.id],
    ]);
    expect(element.textContent).toContain('No movements yet.');
    expect(document.activeElement).toBe(element.querySelector('h3[tabindex="-1"]'));
  });
  it('ignores an old household list response after switching households', async () => {
    const old = deferred<{ accounts: Account[] }>();
    const { api, fixture, element } = await setup((h) =>
      h === 'one'
        ? old.promise
        : Promise.resolve({ accounts: [account('two-account', 'Current household account')] }),
    );
    api.selectedId.set('two');
    await fixture.whenStable();
    old.resolve({ accounts: [account('private', 'Previous private account')] });
    await Promise.resolve();
    await fixture.whenStable();
    expect(element.textContent).toContain('Current household account');
    expect(element.textContent).not.toContain('Previous private account');
  });
  it('discards an in-flight creation result and clears inputs on household switch', async () => {
    const pending = deferred<Account>();
    const { api, fixture, service, load, element, overlay } = await setup(async () => ({
      accounts: [],
    }));
    service.create.mockReturnValue(pending.promise);
    element.querySelector<HTMLButtonElement>('.pagehead button')!.click();
    await fixture.whenStable();
    await vi.waitFor(() =>
      expect(overlay.querySelector('input[formcontrolname="name"]')).not.toBeNull(),
    );
    const name = overlay.querySelector<HTMLInputElement>('input[formcontrolname="name"]')!;
    name.value = 'Previous private account';
    name.dispatchEvent(new Event('input'));
    overlay
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await Promise.resolve();
    expect(service.create).toHaveBeenCalledOnce();
    const dialogs = TestbedHarnessEnvironment.documentRootLoader(fixture);
    await (await dialogs.getHarness(MatDialogHarness)).close();
    expect(await dialogs.hasHarness(MatDialogHarness)).toBe(true);
    api.selectedId.set('two');
    await fixture.whenStable();
    pending.resolve(account('private', 'Previous private account'));
    await Promise.resolve();
    await fixture.whenStable();
    expect(element.textContent).not.toContain('Previous private account');
    expect(await dialogs.hasHarness(MatDialogHarness)).toBe(false);
    expect(load).not.toHaveBeenCalled();
  });
  it('defaults financial dates to the household date around UTC midnight', async () => {
    vi.setSystemTime(new Date('2026-01-01T23:30:00Z'));
    const { element, fixture, overlay } = await setup(async () => ({ accounts: [] }));
    element.querySelector<HTMLButtonElement>('.pagehead button')!.click();
    await fixture.whenStable();
    expect(overlay.querySelector<HTMLInputElement>('input[type="date"]')?.value).toBe('2026-01-02');
  });

  it.each([
    ['en', '+1012.34', '+1,012.34 EUR', 'Nov 24, 2026. Confirm'],
    ['ru', '+1012.34', '+1\u00a0012,34 EUR', '24 нояб. 2026 г. Подтвердите'],
    ['sr', '+1012.34', '+1.012,34 EUR', '24. 11. 2026. Potvrdite'],
    ['en', '-1012.34', '−1,012.34 EUR', 'Nov 24, 2026. Confirm'],
    ['ru', '-1012,34', '−1\u00a0012,34 EUR', '24 нояб. 2026 г. Подтвердите'],
    ['sr', '1012,34', '+1.012,34 EUR', '24. 11. 2026. Potvrdite'],
  ] as const)('localizes the %s balance review for %s', async (language, input, amount, date) => {
    const euro: Account = { ...account('euro', 'Euro savings'), currency: 'EUR' };
    const { fixture, element, service } = await setup(async () => ({ accounts: [euro] }));
    service.get.mockResolvedValue(euro);
    service.movements.mockResolvedValue({ movements: [], nextCursor: null });
    await (await TestbedHarnessEnvironment.loader(fixture).getHarness(
      MatButtonHarness.with({ text: euro.name }),
    )).click();
    TestBed.inject(Localization).set(language);
    const field = element.querySelector<HTMLInputElement>('[formcontrolname="amount"]')!;
    const dateField = element.querySelector<HTMLInputElement>('[formcontrolname="date"]')!;
    field.value = input;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    dateField.value = '2026-11-24';
    dateField.dispatchEvent(new Event('input', { bubbles: true }));
    await fixture.whenStable();
    field.form!.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await fixture.whenStable();
    const review = field.form!.querySelector('[role="status"]')!.textContent!;
    expect(review).toContain(amount);
    expect(review).toContain(date);
    expect(review).not.toContain('..');
    expect(service.adjust).not.toHaveBeenCalled();
  });

  it('starts a new adjustment when opening a different account or creating one', async () => {
    vi.setSystemTime(new Date('2026-01-01T23:30:00Z'));
    const euro: Account = { ...account('euro', 'Euro savings'), currency: 'EUR' };
    const cash = account('cash', 'Cash');
    const newAccount = account('new', 'New bank account');
    const { fixture, element, overlay, service } = await setup(async () => ({
      accounts: [euro, cash],
    }));
    service.get.mockImplementation(async (_householdId, id) =>
      [euro, cash, newAccount].find((row) => row.id === id),
    );
    service.movements.mockResolvedValue({ movements: [], nextCursor: null });
    service.create.mockResolvedValue(newAccount);

    const page = TestbedHarnessEnvironment.loader(fixture);
    const click = async (text: string) =>
      (await page.getHarness(MatButtonHarness.with({ text }))).click();
    const field = (name: 'amount' | 'date') =>
      element.querySelector<HTMLInputElement>(`[formcontrolname="${name}"]`)!;
    const enterDraft = async () => {
      field('amount').value = '+11.22';
      field('amount').dispatchEvent(new Event('input', { bubbles: true }));
      field('date').value = '2025-11-30';
      field('date').dispatchEvent(new Event('input', { bubbles: true }));
      await click('Review change');
    };
    const expectFreshDraft = () => {
      expect(field('amount').value).toBe('');
      expect(field('date').value).toBe('2026-01-02');
      expect(element.textContent).not.toContain('Confirm balance change');
    };

    await click(euro.name);
    await enterDraft();
    expect(element.textContent).toContain('Confirm balance change');
    await click(euro.name);
    expect(field('amount').value).toBe('+11.22');
    expect(field('date').value).toBe('2025-11-30');
    await click(cash.name);
    expectFreshDraft();

    await enterDraft();
    await click('Add account');
    const name = overlay.querySelector<HTMLInputElement>('[formcontrolname="name"]')!;
    name.value = newAccount.name;
    name.dispatchEvent(new Event('input', { bubbles: true }));
    overlay.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await fixture.whenStable();
    expect(element.querySelector('#detail-heading')?.textContent?.trim()).toBe(newAccount.name);
    expectFreshDraft();
    expect(service.adjust).not.toHaveBeenCalled();
  });

  it('focuses invalid adjustment fields and clears their errors as they are corrected', async () => {
    const cash = account('cash', 'Cash');
    const { fixture, element, service } = await setup(async () => ({ accounts: [cash] }));
    service.get.mockResolvedValue(cash);
    service.movements.mockResolvedValue({ movements: [], nextCursor: null });
    const page = TestbedHarnessEnvironment.loader(fixture);
    await (await page.getHarness(MatButtonHarness.with({ text: cash.name }))).click();

    const amount = element.querySelector<HTMLInputElement>('[formcontrolname="amount"]')!;
    const date = element.querySelector<HTMLInputElement>('[formcontrolname="date"]')!;
    const form = amount.form!;
    const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    const update = (field: HTMLInputElement, value: string) => {
      field.value = value;
      field.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const descriptions = (field: HTMLInputElement) =>
      (field.getAttribute('aria-describedby') ?? '')
        .split(' ')
        .map((id) => form.querySelector(`[id="${id}"]`)?.textContent?.trim());
    const amountError = 'Enter a nonzero change with at most two decimal places.';
    const dateError = 'Enter a valid date for the balance change.';

    update(amount, '0');
    update(date, '');
    await fixture.whenStable();
    expect(form.querySelector('mat-error')).toBeNull();

    submit.focus();
    submit.click();
    await fixture.whenStable();
    expect(document.activeElement).toBe(amount);
    expect(amount.getAttribute('aria-invalid')).toBe('true');
    expect(date.getAttribute('aria-invalid')).toBe('true');
    expect(descriptions(amount)).toContain(amountError);
    expect(descriptions(date)).toContain(dateError);
    expect(element.querySelector('.alert')).toBeNull();

    update(amount, '-1.25');
    await fixture.whenStable();
    expect(amount.getAttribute('aria-invalid')).toBe('false');
    expect(descriptions(amount)).not.toContain(amountError);
    expect(form.textContent).not.toContain(amountError);
    expect(descriptions(date)).toContain(dateError);

    submit.click();
    await fixture.whenStable();
    expect(document.activeElement).toBe(date);

    update(date, '2026-01-02');
    await fixture.whenStable();
    expect(date.getAttribute('aria-invalid')).toBe('false');
    expect(form.querySelector('mat-error')).toBeNull();

    submit.click();
    await fixture.whenStable();
    expect(submit.textContent).toContain('Confirm balance change');
    expect(form.querySelector('mat-error')).toBeNull();
    expect(service.adjust).not.toHaveBeenCalled();

    service.adjust.mockResolvedValue(cash);
    submit.click();
    await fixture.whenStable();
    expect(service.adjust).toHaveBeenCalledExactlyOnceWith('one', cash, '-125', '2026-01-02');
    expect(amount.value).toBe('');
    expect(form.querySelector('mat-error')).toBeNull();
  });

  it('returns focus to the inline adjustment after delayed success and prevents duplicate confirmation', async () => {
    const cash = account('cash', 'Cash');
    const pending = deferred<Account>();
    const { fixture, element, service } = await setup(async () => ({ accounts: [cash] }));
    service.get.mockResolvedValue(cash);
    service.movements.mockResolvedValue({ movements: [], nextCursor: null });
    service.adjust.mockReturnValue(pending.promise);
    const page = TestbedHarnessEnvironment.loader(fixture);
    await (await page.getHarness(MatButtonHarness.with({ text: cash.name }))).click();
    const amount = element.querySelector<HTMLInputElement>('[formcontrolname="amount"]')!;
    const date = element.querySelector<HTMLInputElement>('[formcontrolname="date"]')!;
    const form = amount.form!;
    const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    amount.value = '+1234.56';
    amount.dispatchEvent(new Event('input', { bubbles: true }));
    date.value = '2026-11-24';
    date.dispatchEvent(new Event('input', { bubbles: true }));
    submit.focus();
    submit.click();
    await fixture.whenStable();
    expect(submit.textContent).toContain('Confirm balance change');
    expect(service.adjust).not.toHaveBeenCalled();
    submit.click();
    await fixture.whenStable();
    expect(submit.disabled).toBe(true);
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await fixture.whenStable();
    expect(service.adjust).toHaveBeenCalledExactlyOnceWith('one', cash, '123456', '2026-11-24');
    pending.resolve({ ...cash, version: 2, balanceMinor: '123456', availableMinor: '123456' });
    await Promise.resolve();
    await fixture.whenStable();
    expect(element.textContent).toContain('Balance change recorded.');
    expect(document.activeElement).toBe(amount);
    expect(amount.value).toBe('');
    expect(submit.disabled).toBe(false);
  });

  it('links creation errors to their controls and clears each error on correction', async () => {
    const { fixture, element, overlay, service } = await setup(async () => ({ accounts: [] }));
    const saved = account('created', 'Everyday account');
    service.create.mockResolvedValue(saved);
    service.get.mockResolvedValue(saved);
    service.movements.mockResolvedValue({ movements: [], nextCursor: null });
    element.querySelector<HTMLButtonElement>('.pagehead button')!.click();
    await fixture.whenStable();

    const input = (name: string) =>
      overlay.querySelector<HTMLInputElement>(`[formcontrolname="${name}"]`)!;
    const update = (name: string, value: string) => {
      input(name).value = value;
      input(name).dispatchEvent(new Event('input', { bubbles: true }));
    };
    const descriptions = (name: string) =>
      (input(name).getAttribute('aria-describedby') ?? '')
        .split(' ')
        .map((id) => overlay.querySelector(`[id="${id}"]`)?.textContent?.trim())
        .filter(Boolean);
    const isInvalid = (name: string) => input(name).getAttribute('aria-invalid') === 'true';
    const submit = () => overlay.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    const hint = 'Enter both fields to help match bank messages. Never enter the full card number.';

    update('name', '   ');
    update('opening', '7.999');
    update('date', '');
    update('cardLastFour', '0012');
    await fixture.whenStable();
    submit();
    await fixture.whenStable();

    expect(document.activeElement).toBe(input('name'));
    expect(service.create).not.toHaveBeenCalled();
    expect(descriptions('name')).toContain('Enter an account name.');
    expect(descriptions('bankName')).toEqual(
      expect.arrayContaining([hint, 'Enter a bank name for these card digits.']),
    );
    expect(descriptions('opening')).toContain(
      'Enter a valid opening balance with at most two decimal places.',
    );
    expect(descriptions('date')).toContain('Enter a valid opening date.');
    expect(['name', 'bankName', 'opening', 'date'].every(isInvalid)).toBe(true);

    update('name', ' Everyday account ');
    update('bankName', ' Sample Bank ');
    update('cardLastFour', '12x');
    await fixture.whenStable();

    expect(isInvalid('name')).toBe(false);
    expect(isInvalid('bankName')).toBe(false);
    expect(descriptions('bankName')).toEqual([hint]);
    expect(descriptions('cardLastFour')).toEqual(
      expect.arrayContaining([hint, 'Enter exactly four card digits.']),
    );
    expect(isInvalid('opening')).toBe(true);
    expect(isInvalid('date')).toBe(true);

    submit();
    await fixture.whenStable();
    expect(document.activeElement).toBe(input('cardLastFour'));
    update('cardLastFour', '');
    await fixture.whenStable();
    expect(isInvalid('cardLastFour')).toBe(true);
    update('cardLastFour', '0012');
    update('opening', '90071992547409.92');
    await fixture.whenStable();
    submit();
    await fixture.whenStable();
    expect(document.activeElement).toBe(input('opening'));
    expect(descriptions('opening')).toContain('Enter a smaller opening balance.');
    expect(service.create).not.toHaveBeenCalled();

    update('opening', '7.99');
    update('date', '10000-02-03');
    await fixture.whenStable();
    submit();
    await fixture.whenStable();
    expect(document.activeElement).toBe(input('date'));
    expect(descriptions('date')).toContain('Enter a valid opening date.');
    expect(service.create).not.toHaveBeenCalled();

    update('date', '2026-02-03');
    await fixture.whenStable();
    expect(descriptions('cardLastFour')).toEqual([hint]);

    submit();
    await fixture.whenStable();
    expect(service.create).toHaveBeenCalledWith(
      'one',
      expect.objectContaining({
        name: 'Everyday account',
        bankName: 'Sample Bank',
        cardLastFour: '0012',
        openingBalanceMinor: '799',
        openingDate: '2026-02-03',
      }),
    );
  });

  it('focuses an inactive owner on edit and clears the error when Household is selected', async () => {
    const row = { ...account('editable', 'Checking account'), ownerMemberId: 'former', version: 2 };
    const { fixture, service, overlay } = await setup(async () => ({ accounts: [row] }));
    service.get.mockResolvedValue(row);
    service.movements.mockResolvedValue({ movements: [], nextCursor: null });
    service.update.mockResolvedValue({ ...row, ownerMemberId: null });
    const page = TestbedHarnessEnvironment.loader(fixture);
    const overlays = TestbedHarnessEnvironment.documentRootLoader(fixture);
    await (await page.getHarness(MatButtonHarness.with({ text: row.name }))).click();
    await (await page.getHarness(MatButtonHarness.with({ text: 'Edit account' }))).click();
    const dialog = await overlays.getHarness(MatDialogHarness);
    const save = await dialog.getHarness(MatButtonHarness.with({ text: 'Save changes' }));
    await save.click();

    const owner = overlay.querySelector<HTMLSelectElement>(
      'select[formcontrolname="ownerMemberId"]',
    )!;
    expect(document.activeElement).toBe(owner);
    expect(owner.getAttribute('aria-invalid')).toBe('true');
    const error = overlay.querySelector(`[id="${owner.getAttribute('aria-describedby')}"]`);
    expect(error?.textContent?.trim()).toBe('Choose an active owner or Household.');
    expect(overlay.querySelector('[formcontrolname="opening"]')).toBeNull();
    expect(overlay.querySelector('[formcontrolname="date"]')).toBeNull();
    expect(service.update).not.toHaveBeenCalled();

    owner.value = '';
    owner.dispatchEvent(new Event('change', { bubbles: true }));
    await fixture.whenStable();
    expect(owner.getAttribute('aria-invalid')).toBe('false');
    expect(overlay.querySelector('mat-error')).toBeNull();

    await save.click();
    expect(service.update).toHaveBeenCalledWith(
      'one',
      row.id,
      expect.objectContaining({ ownerMemberId: null, version: row.version }),
    );
  });

  it('retains locked currency when saving changes in the account dialog', async () => {
    const row: Account = {
      ...account('one-account', 'Euro savings'),
      currency: 'EUR',
      currencyLocked: true,
    };
    const { fixture, service } = await setup(async () => ({ accounts: [row] }));
    service.get.mockResolvedValue(row);
    service.movements.mockResolvedValue({ movements: [], nextCursor: null });
    service.update.mockResolvedValue({ ...row, name: 'Renamed savings' });
    const page = TestbedHarnessEnvironment.loader(fixture);
    const overlays = TestbedHarnessEnvironment.documentRootLoader(fixture);
    await (await page.getHarness(MatButtonHarness.with({ text: 'Euro savings' }))).click();
    const edit = await page.getHarness(MatButtonHarness.with({ text: 'Edit account' }));
    await edit.click();
    const dialog = await overlays.getHarness(MatDialogHarness);
    expect(await dialog.getTitleText()).toBe('Edit account');
    const currency = await dialog.getHarness(
      MatNativeSelectHarness.with({
        selector: '[formcontrolname="currency"]',
      }),
    );
    expect(await currency.isDisabled()).toBe(true);
    expect(await (await currency.getOptions({ isSelected: true }))[0].getText()).toBe('EUR');
    await (
      await dialog.getHarness(MatInputHarness.with({ selector: '[formcontrolname="name"]' }))
    ).setValue('Renamed savings');
    await (await dialog.getHarness(MatButtonHarness.with({ text: 'Save changes' }))).click();
    expect(service.update).toHaveBeenCalledWith(
      'one',
      row.id,
      expect.objectContaining({ name: 'Renamed savings', currency: 'EUR', version: row.version }),
    );
    expect(await overlays.hasHarness(MatDialogHarness)).toBe(false);
  });
  it('preserves the draft through conflict, reload failure, review and a second conflict', async () => {
    const old = { ...account('cash', 'Original'), version: 7 };
    const latest: Account = { ...old, name: 'Someone else', type: 'bank', version: 8 };
    const newer = { ...latest, name: 'Another change', version: 9 };
    const { api, fixture, element, overlay, service } = await setup(async () => ({
      accounts: [old],
    }));
    vi.spyOn(api, 'handleError').mockResolvedValue('Could not load account');
    service.get
      .mockResolvedValueOnce(old)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(latest)
      .mockResolvedValueOnce(newer);
    service.movements.mockResolvedValue({ movements: [], nextCursor: null });
    service.update.mockRejectedValue(new ApiError('VERSION_CONFLICT', 'conflict', 409));
    const page = TestbedHarnessEnvironment.loader(fixture);
    await (await page.getHarness(MatButtonHarness.with({ text: 'Original' }))).click();
    await (await page.getHarness(MatButtonHarness.with({ text: 'Edit account' }))).click();
    const name = overlay.querySelector<HTMLInputElement>('[formcontrolname="name"]')!;
    name.value = 'My draft';
    name.dispatchEvent(new Event('input', { bubbles: true }));
    const submit = overlay.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    submit.focus();
    submit.click();
    await fixture.whenStable();
    expect(service.update).toHaveBeenCalledTimes(1);
    expect(service.update.mock.calls[0][2]).toEqual(
      expect.objectContaining({ name: 'My draft', version: 7 }),
    );
    expect(name.value).toBe('My draft');
    expect(submit.disabled).toBe(true);
    expect(document.activeElement).toBe(overlay.querySelector('[data-conflict-heading]'));
    name.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await fixture.whenStable();
    expect(service.update).toHaveBeenCalledTimes(1);
    const click = (label: string) =>
      [...overlay.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)!.click();
    click('Load latest details');
    await fixture.whenStable();
    expect(overlay.textContent).toContain('Could not load account');
    expect(name.value).toBe('My draft');
    expect(submit.disabled).toBe(true);
    click('Load latest details');
    await fixture.whenStable();
    expect(overlay.textContent).toContain('Someone else');
    expect(overlay.textContent).toContain('bank');
    expect(name.value).toBe('My draft');
    expect(submit.disabled).toBe(true);
    click('Keep draft and continue');
    await fixture.whenStable();
    expect(document.activeElement).toBe(name);
    expect(name.value).toBe('My draft');
    submit.click();
    await fixture.whenStable();
    expect(service.update.mock.calls[1][2]).toEqual(
      expect.objectContaining({ name: 'My draft', version: 8 }),
    );
    expect(submit.disabled).toBe(true);
    click('Load latest details');
    await fixture.whenStable();
    expect(overlay.textContent).toContain('Another change');
    expect(name.value).toBe('My draft');
  });

  it('blocks saving an archived account and applies a newly locked currency only after review', async () => {
    const old = { ...account('cash', 'Original'), version: 7 };
    const latest: Account = { ...old, version: 8, currency: 'EUR', currencyLocked: true };
    const { fixture, overlay, service } = await setup(async () => ({ accounts: [old] }));
    service.get
      .mockResolvedValueOnce(old)
      .mockResolvedValueOnce({ ...latest, status: 'archived' })
      .mockResolvedValueOnce(latest);
    service.movements.mockResolvedValue({ movements: [], nextCursor: null });
    service.update.mockRejectedValue(new ApiError('VERSION_CONFLICT', 'conflict', 409));
    const page = TestbedHarnessEnvironment.loader(fixture);
    await (await page.getHarness(MatButtonHarness.with({ text: 'Original' }))).click();
    await (await page.getHarness(MatButtonHarness.with({ text: 'Edit account' }))).click();
    const currency = overlay.querySelector<HTMLSelectElement>('[formcontrolname="currency"]')!;
    const submit = overlay.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    submit.click();
    await fixture.whenStable();
    const click = (label: string) =>
      [...overlay.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)!.click();
    click('Load latest details');
    await fixture.whenStable();
    expect(overlay.textContent).toContain('This account is archived');
    expect(overlay.textContent).not.toContain('Keep draft and continue');
    expect(submit.disabled).toBe(true);
    expect(currency.value).toBe('RSD');
    click('Reload latest details');
    await fixture.whenStable();
    expect(overlay.textContent).toContain('Currency is now locked');
    expect(currency.value).toBe('RSD');
    click('Keep draft and continue');
    await fixture.whenStable();
    expect(currency.value).toBe('EUR');
    expect(currency.disabled).toBe(true);
    submit.click();
    await fixture.whenStable();
    expect(service.update.mock.calls[1][2]).toEqual(
      expect.objectContaining({ currency: 'EUR', version: 8 }),
    );
  });
});
