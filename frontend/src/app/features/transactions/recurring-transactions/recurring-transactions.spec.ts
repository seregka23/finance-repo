import { OverlayContainer } from '@angular/cdk/overlay';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { MATERIAL_ANIMATIONS } from '@angular/material/core';
import { vi } from 'vitest';
import { Api } from '../../../core/api';
import { Localization } from '../../../core/i18n/localization';
import { AccountsService } from '../../accounts/accounts.service';
import { CategoriesService } from '../../categories/categories.service';
import { RecurringTransactions } from './recurring-transactions';

it('validates a foreign-currency plan, sends the localized amount and rate, and displays safe errors', async () => {
  const request = vi.fn().mockResolvedValueOnce({ items: [] }).mockResolvedValueOnce({
    id: 'rule',
    type: 'expense',
    version: 1,
    disabledAt: null,
    title: 'Интернет',
    accountId: 'euro',
    accountName: 'Euro',
    categoryId: 'utilities',
    categoryName: 'Utilities',
    amountMinor: '1250',
    currency: 'EUR',
    exchangeRate: '117.25',
    dayOfMonth: 31,
    nextDate: '2027-01-31',
    lastError: 'UNRECOGNIZED_PROVIDER_TEXT',
  });
  TestBed.configureTestingModule({
    providers: [
      { provide: Api, useValue: { selectedId: signal('home'), request } },
      {
        provide: AccountsService,
        useValue: {
          list: async () => ({
            accounts: [{ id: 'euro', name: 'Euro', currency: 'EUR', status: 'active' }],
          }),
        },
      },
      {
        provide: CategoriesService,
        useValue: {
          listEligible: async (_id: string, type: string) => ({ categories: type === 'expense' ? [{ id: 'utilities', name: 'Utilities', type: 'expense' }] : [] }),
        },
      },
      { provide: MATERIAL_ANIMATIONS, useValue: { animationsDisabled: true } },
    ],
  });
  TestBed.inject(Localization).language.set('ru');
  const fixture = TestBed.createComponent(RecurringTransactions);
  fixture.componentRef.setInput('householdId', 'home');
  await fixture.whenStable();

  fixture.nativeElement.querySelector('button').click();
  await fixture.whenStable();
  const overlay = TestBed.inject(OverlayContainer).getContainerElement();
  const selects = overlay.querySelectorAll('select');
  const setValue = (control: HTMLInputElement | HTMLSelectElement, value: string) => {
    control.value = value;
    control.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const selectByLabel = (label: string) => Array.from(selects).find(control => control.closest('mat-form-field')?.querySelector('mat-label')?.textContent?.trim() === label)!;
  setValue(selectByLabel('Счёт'), 'euro');
  setValue(selectByLabel('Категория'), 'utilities');
  await fixture.whenStable();
  const fields = overlay.querySelectorAll('input');
  expect(fields).toHaveLength(4);
  setValue(fields[0], '  Интернет  ');
  setValue(fields[1], '12,50');
  setValue(fields[2], '32');
  setValue(fields[3], '117,25');
  const save = overlay.querySelector<HTMLButtonElement>('button[type=submit]')!;
  save.click();
  await fixture.whenStable();
  expect(request).toHaveBeenCalledTimes(1);
  expect(overlay.textContent).toContain('Введите число от 1 до 31.');

  setValue(fields[2], '31');
  save.click();
  await fixture.whenStable();
  expect(request).toHaveBeenNthCalledWith(2, '/households/home/recurring-transactions', 'POST', {
    type: 'expense',
    title: 'Интернет',
    accountId: 'euro',
    categoryId: 'utilities',
    amountMinor: '1250',
    dayOfMonth: 31,
    exchangeRate: '117.25',
  });
  const text = fixture.nativeElement.textContent as string;
  expect(text).toContain('12,50 EUR');
  expect(text).toContain('Не удалось провести расход.');
  expect(text).not.toContain('UNRECOGNIZED_PROVIDER_TEXT');
});
