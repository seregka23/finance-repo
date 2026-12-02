import { TestbedHarnessEnvironment } from '@angular/cdk/testing/testbed';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatButtonHarness } from '@angular/material/button/testing';
import { MATERIAL_ANIMATIONS } from '@angular/material/core';
import { MatDialogHarness } from '@angular/material/dialog/testing';
import { MatInputHarness, MatNativeSelectHarness } from '@angular/material/input/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { Api } from '../../core/api';
import { Localization } from '../../core/i18n/localization';
import { Workspace } from '../../core/workspace';
import { AccountsService } from '../accounts/accounts.service';
import { Reserves } from './reserves';
import { Reserve, ReserveMovement, ReservesService } from './reserves.service';

const testAccounts = [
  { id: 'euro', name: 'Euro wallet', currency: 'EUR', status: 'active' },
  { id: 'dinar', name: 'Dinar wallet', currency: 'RSD', status: 'active' },
  { id: 'old', name: 'Old wallet', currency: 'EUR', status: 'archived' },
];

function setup(service: Partial<ReservesService>, language: 'ru' | 'en' = 'en') {
  const workspace = { load: vi.fn() };
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: MATERIAL_ANIMATIONS, useValue: { animationsDisabled: true } },
      {
        provide: Api,
        useValue: {
          selectedId: signal('household'),
          handleError: async (error: Error) => error.message,
        },
      },
      { provide: Workspace, useValue: workspace },
      { provide: ReservesService, useValue: service },
      { provide: AccountsService, useValue: { list: async () => ({ accounts: testAccounts }) } },
    ],
  });
  const i18n = TestBed.inject(Localization);
  i18n.language.set(language);
  const fixture = TestBed.createComponent(Reserves);
  const page = TestbedHarnessEnvironment.loader(fixture);
  const overlays = TestbedHarnessEnvironment.documentRootLoader(fixture);
  const button = (text: string) => MatButtonHarness.with({ text: i18n.t(text) });
  return { fixture, page, overlays, button, i18n, workspace };
}

it('creates and renames a reserve and submits exact localized movements', async () => {
  let row: Reserve = {
    id: 'reserve',
    name: 'Travel',
    accountId: 'euro',
    currency: 'EUR',
    balanceMinor: '0',
    status: 'active',
  };
  const rows: Reserve[] = [];
  const movements: ReserveMovement[] = [];
  const service = {
    list: async () => ({ reserves: rows }),
    get: async () => row,
    create: vi.fn(async () => {
      rows.push(row);
      return row;
    }),
    update: vi.fn(async (_household: string, _reserve: string, changes: { name?: string }) => {
      row = { ...row, ...changes };
      rows[0] = row;
      return row;
    }),
    movements: async () => ({ movements, nextCursor: null }),
    move: vi.fn(async (_household: string, _reserve: string, type: string, minor: string) => {
      const amount = type === 'release' ? -BigInt(minor) : BigInt(minor);
      const movement = {
        id: String(movements.length + 1),
        reserveId: row.id,
        accountId: row.accountId,
        transactionId: null,
        movementDate: '2026-02-03',
        createdAt: '2026-02-03T00:00:00Z',
        type,
        amountMinor: String(amount),
      };
      movements.unshift(movement);
      row = { ...row, balanceMinor: String(BigInt(row.balanceMinor) + amount) };
      rows[0] = row;
      return { reserve: row, movement };
    }),
  };
  const { fixture, page, overlays, button, i18n } = setup(service, 'ru');
  await (await page.getHarness(button('Create reserve'))).click();
  const create = await overlays.getHarness(MatDialogHarness);
  const account = await create.getHarness(MatNativeSelectHarness);
  expect(await (await account.getOptions({ isSelected: true }))[0].getText()).toBe(
    'Euro wallet · EUR',
  );
  await (await create.getHarness(MatInputHarness)).setValue('Travel');
  await (await create.getHarness(button('Save'))).click();
  expect(service.create).toHaveBeenCalledWith('household', 'euro', 'Travel');

  for (const [action, type, value, expected] of [
    ['Allocate funds', 'allocation', '12,34', '1234'],
    ['Release funds', 'release', '0,05', '5'],
  ]) {
    await (await page.getHarness(button(action))).click();
    const dialog = await overlays.getHarness(MatDialogHarness);
    expect(await dialog.getContentText()).toContain('EUR');
    await (await dialog.getHarness(MatInputHarness)).setValue(value);
    await (await dialog.getHarness(button('Save'))).click();
    expect(service.move).toHaveBeenLastCalledWith('household', 'reserve', type, expected);
  }
  await (await page.getHarness(button('Edit reserve'))).click();
  const edit = await overlays.getHarness(MatDialogHarness);
  const name = await edit.getHarness(MatInputHarness);
  expect(await name.getValue()).toBe('Travel');
  expect(await (await edit.getHarness(MatNativeSelectHarness)).isDisabled()).toBe(true);
  expect(await edit.getContentText()).toContain(
    i18n.t('Release all reserved funds before changing the account.'),
  );
  await name.setValue('   ');
  await (await edit.getHarness(button('Save'))).click();
  expect(service.update).not.toHaveBeenCalled();
  expect(await edit.getContentText()).toContain(
    i18n.t('Enter a reserve name of up to 100 characters.'),
  );
  await name.setValue('  Summer travel  ');
  await (await edit.getHarness(button('Save'))).click();
  expect(service.update).toHaveBeenCalledWith('household', 'reserve', { name: 'Summer travel' });

  await vi.waitFor(() => {
    const text = fixture.nativeElement.textContent;
    expect(fixture.nativeElement.querySelector('.detail h2').textContent).toBe('Summer travel');
    expect(fixture.nativeElement.querySelector('.reserve-row b').textContent).toBe('Summer travel');
    expect(text).toContain('12,29 EUR');
    expect(text).toContain('−0,05 EUR');
    expect(text).toContain('2026-02-03');
  });
});

it('relinks a used reserve and keeps archived movement history available after deletion', async () => {
  const source: Reserve = {
    id: 'reserve',
    name: 'Travel',
    accountId: 'old',
    currency: 'EUR',
    balanceMinor: '0',
    status: 'active',
  };
  const replacement: Reserve = {
    ...source,
    id: 'replacement',
    accountId: 'dinar',
    currency: 'RSD',
  };
  const rows = new Map([[source.id, source]]);
  const movement: ReserveMovement = {
    id: 'movement',
    reserveId: source.id,
    accountId: source.accountId,
    transactionId: null,
    type: 'release',
    movementDate: '2026-02-03',
    createdAt: '2026-02-03T00:00:00Z',
    amountMinor: '-1234',
  };
  const service = {
    list: async () => ({ reserves: [...rows.values()] }),
    get: vi.fn(async (_household: string, id: string) => rows.get(id)!),
    update: vi.fn(async () => {
      rows.set(source.id, { ...source, status: 'archived' });
      rows.set(replacement.id, replacement);
      return replacement;
    }),
    remove: vi
      .fn(async () => {
        const archived: Reserve = { ...replacement, status: 'archived' };
        rows.set(replacement.id, archived);
        return archived;
      })
      .mockRejectedValueOnce(
        new Error('Remove reserve funding from linked expenses before archiving this reserve.'),
      ),
    movements: async (_household: string, id: string) => ({
      movements: id === source.id ? [movement] : [],
      nextCursor: null,
    }),
  };
  const { page, overlays, fixture, button, workspace } = setup(service);
  await fixture.whenStable();
  await (await page.getHarness(button('Manage'))).click();
  await (await page.getHarness(button('Edit reserve'))).click();
  const edit = await overlays.getHarness(MatDialogHarness);
  const account = await edit.getHarness(MatNativeSelectHarness);
  expect(await (await account.getOptions({ isSelected: true }))[0].getText()).toContain(
    'Old wallet · EUR',
  );
  expect(await account.isDisabled()).toBe(false);
  await account.selectOptions({ text: 'Dinar wallet · RSD' });
  await (await edit.getHarness(button('Save'))).click();
  expect(service.update).toHaveBeenCalledWith('household', source.id, { accountId: 'dinar' });
  await vi.waitFor(() => expect(service.get).toHaveBeenLastCalledWith('household', replacement.id));
  expect(fixture.nativeElement.querySelector('.detail').textContent).toContain('Dinar wallet');

  await (await page.getHarness(button('Delete reserve'))).click();
  let confirmation = await overlays.getHarness(MatDialogHarness);
  expect(await confirmation.getRole()).toBe('alertdialog');
  expect(await confirmation.getContentText()).toContain(
    'Any remaining funds will become available in the linked account.',
  );
  await (await confirmation.getHarness(button('Cancel'))).click();
  expect(service.remove).not.toHaveBeenCalled();

  await (await page.getHarness(button('Delete reserve'))).click();
  confirmation = await overlays.getHarness(MatDialogHarness);
  await (await confirmation.getHarness(button('Delete'))).click();
  expect(await confirmation.getContentText()).toContain(
    'Remove reserve funding from linked expenses before archiving this reserve.',
  );
  expect(await page.hasHarness(button('Manage'))).toBe(true);

  await (await confirmation.getHarness(button('Delete'))).click();
  expect(service.remove).toHaveBeenCalledWith('household', replacement.id);
  expect(workspace.load).toHaveBeenCalledTimes(2);
  expect(await page.hasHarness(button('Manage'))).toBe(false);

  await (await page.getHarness(button('Archived reserves'))).click();
  const historyButtons = await page.getAllHarnesses(button('View history'));
  expect(historyButtons).toHaveLength(2);
  await historyButtons[0].click();
  await vi.waitFor(() => {
    expect(fixture.nativeElement.querySelector('.detail').textContent).toContain('2026-02-03');
  });
  expect(await page.hasHarness(button('Edit reserve'))).toBe(false);
  expect(await page.hasHarness(button('Delete reserve'))).toBe(false);
});
