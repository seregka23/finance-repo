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

it('creates a reserve in the account currency and submits exact localized movements', async () => {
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
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: MATERIAL_ANIMATIONS, useValue: { animationsDisabled: true } },
      { provide: Api, useValue: { selectedId: signal('household') } },
      { provide: Workspace, useValue: { load: vi.fn() } },
      { provide: ReservesService, useValue: service },
      {
        provide: AccountsService,
        useValue: {
          list: async () => ({
            accounts: [{ id: 'euro', name: 'Euro wallet', currency: 'EUR', status: 'active' }],
          }),
        },
      },
    ],
  });
  const i18n = TestBed.inject(Localization);
  i18n.language.set('ru');
  const fixture = TestBed.createComponent(Reserves);
  const page = TestbedHarnessEnvironment.loader(fixture);
  const overlays = TestbedHarnessEnvironment.documentRootLoader(fixture);
  const button = (text: string) => MatButtonHarness.with({ text: i18n.t(text) });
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
  await vi.waitFor(() => {
    const text = fixture.nativeElement.textContent;
    expect(text).toContain('12,29 EUR');
    expect(text).toContain('−0,05 EUR');
    expect(text).toContain('2026-02-03');
  });
});
