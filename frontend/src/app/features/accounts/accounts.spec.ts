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
import type { Account } from './account.model';
import { Api } from '../../core/api';
import { Workspace } from '../../core/workspace';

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
});
