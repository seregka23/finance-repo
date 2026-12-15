import { TestbedHarnessEnvironment } from '@angular/cdk/testing/testbed';
import { TestBed } from '@angular/core/testing';
import { MatButtonHarness } from '@angular/material/button/testing';
import { MATERIAL_ANIMATIONS } from '@angular/material/core';
import { MatDialogHarness } from '@angular/material/dialog/testing';
import { MatInputHarness, MatNativeSelectHarness } from '@angular/material/input/testing';
import { provideRouter } from '@angular/router';
import { signal } from '@angular/core';
import { vi } from 'vitest';
import { Budgets, percent, Plan, progress } from './budgets';
import { Api } from '../../core/api';
import { Localization } from '../../core/i18n/localization';
import { Workspace } from '../../core/workspace';
import { CategoriesService } from '../categories/categories.service';

function emptyPlannedExpenses(path: string) {
  return {
    month: new URLSearchParams(path.split('?')[1]).get('month'),
    items: [],
    totalMinor: '0',
    availableMinor: null,
    remainingMinor: null,
  };
}

it('formats signed basis points exactly and clamps only the visual progress', () => {
  expect(percent('2000')).toBe('20%');
  expect(percent('-125')).toBe('−1.25%');
  expect(percent('900719925474099100')).toBe('9,007,199,254,740,991%');
  expect(percent('-125', 'ru-RU')).toBe('−1,25%');
  expect(progress('-125')).toBe(0);
  expect(progress('12001')).toBe(100);
});

it.each([
  {
    language: 'en',
    add: 'Add budget',
    edit: 'Edit',
    save: 'Save',
    remove: 'Delete',
    cancel: 'Cancel',
    amount: '12.34',
    percentText: '120.01%',
  },
  {
    language: 'ru',
    add: 'Добавить бюджет',
    edit: 'Изменить',
    save: 'Сохранить',
    remove: 'Удалить',
    cancel: 'Отмена',
    amount: '12,34',
    percentText: '120,01%',
  },
  {
    language: 'sr',
    add: 'Dodaj budžet',
    edit: 'Izmeni',
    save: 'Sačuvaj',
    remove: 'Obriši',
    cancel: 'Otkaži',
    amount: '12,34',
    percentText: '120,01%',
  },
] as const)('creates, edits and removes a budget in $language', async (labels) => {
  const month = '2026-11';
  const path = '/households/h/plans';
  let plans: Plan[] = [];
  const request = vi.fn(async (url: string, method?: string, body?: { limitMinor: string }) => {
    if (url.includes('/planned-expenses?')) return emptyPlannedExpenses(url);
    if (method === 'POST') {
      plans = [
        {
          id: 'p',
          month,
          categoryId: 'food',
          categoryName: 'Food',
          categoryStatus: 'active',
          limitMinor: body!.limitMinor,
          actualMinor: '2000',
          remainingMinor: '0',
          overspentMinor: '766',
          utilizationBasisPoints: '12001',
          missingFxCount: 0,
        },
      ];
    }
    if (method === 'PATCH') plans = [{ ...plans[0], limitMinor: body!.limitMinor }];
    if (method === 'DELETE') plans = [];
    return { month, plans };
  });
  TestBed.configureTestingModule({
    imports: [Budgets],
    providers: [
      provideRouter([]),
      { provide: MATERIAL_ANIMATIONS, useValue: { animationsDisabled: true } },
      { provide: Api, useValue: { selectedId: signal('h'), request } },
      { provide: Workspace, useValue: { load: vi.fn() } },
      {
        provide: CategoriesService,
        useValue: { listEligible: async () => ({ categories: [{ id: 'food', name: 'Food' }] }) },
      },
    ],
  });
  TestBed.inject(Localization).language.set(labels.language);
  const fixture = TestBed.createComponent(Budgets);
  const page = TestbedHarnessEnvironment.loader(fixture);
  const overlay = TestbedHarnessEnvironment.documentRootLoader(fixture);
  const add = await page.getHarness(MatButtonHarness.with({ text: labels.add }));
  await add.click();
  let dialog = await overlay.getHarness(MatDialogHarness);
  expect(await dialog.getTitleText()).toBe(labels.add);
  expect(await dialog.getAriaLabelledby()).toBeTruthy();
  const category = await dialog.getHarness(MatNativeSelectHarness);
  expect(await (await category.getOptions({ isSelected: true }))[0].getText()).toBe('Food');
  await (await dialog.getHarness(MatInputHarness)).setValue(labels.amount);
  await (await dialog.getHarness(MatButtonHarness.with({ text: labels.save }))).click();
  expect(request).toHaveBeenCalledWith(path, 'POST', {
    month,
    categoryId: 'food',
    limitMinor: '1234',
  });
  const progressBar = fixture.nativeElement.querySelector('[role="progressbar"]');
  expect(progressBar.getAttribute('aria-valuenow')).toBe('100');
  expect(progressBar.getAttribute('aria-valuetext')).toBe(labels.percentText);

  const edit = await page.getHarness(MatButtonHarness.with({ text: labels.edit }));
  await edit.click();
  dialog = await overlay.getHarness(MatDialogHarness);
  const amount = await dialog.getHarness(MatInputHarness);
  expect(await amount.getValue()).toBe(labels.amount);
  await amount.setValue(labels.amount.replace('12', '22'));
  await (await dialog.getHarness(MatButtonHarness.with({ text: labels.save }))).click();
  expect(request).toHaveBeenCalledWith(`${path}/p`, 'PATCH', { limitMinor: '2234' });

  const remove = await page.getHarness(MatButtonHarness.with({ text: labels.remove }));
  await remove.click();
  dialog = await overlay.getHarness(MatDialogHarness);
  expect(await dialog.getRole()).toBe('alertdialog');
  const cancel = await dialog.getHarness(MatButtonHarness.with({ text: labels.cancel }));
  expect(await cancel.isDisabled()).toBe(false);
  await dialog.close();
  expect(await (await remove.host()).isFocused()).toBe(true);
  expect(request).not.toHaveBeenCalledWith(`${path}/p`, 'DELETE');

  await remove.click();
  dialog = await overlay.getHarness(MatDialogHarness);
  await (await dialog.getHarness(MatButtonHarness.with({ text: labels.remove }))).click();
  expect(request).toHaveBeenCalledWith(`${path}/p`, 'DELETE');
  expect(await page.getAllHarnesses(MatButtonHarness.with({ text: labels.remove }))).toHaveLength(
    0,
  );
  expect(document.activeElement).toBe(fixture.nativeElement.querySelector('h1'));
});

it('displays missing FX as an incomplete subtotal without a progress claim', async () => {
  const budgets = {
    month: '2026-11',
    plans: [
      {
        id: 'p',
        month: '2026-11',
        categoryId: 'c',
        categoryName: 'Food',
        categoryStatus: 'active',
        limitMinor: '1000000',
        actualMinor: '800000',
        remainingMinor: null,
        overspentMinor: null,
        utilizationBasisPoints: null,
        missingFxCount: 1,
      },
    ],
  };
  const request = vi.fn(async (url: string) =>
    url.includes('/planned-expenses?') ? emptyPlannedExpenses(url) : budgets,
  );
  TestBed.configureTestingModule({
    imports: [Budgets],
    providers: [
      provideRouter([]),
      {
        provide: Api,
        useValue: { selectedId: signal('h'), request, handleError: async () => 'error' },
      },
      { provide: Workspace, useValue: { load: vi.fn() } },
      {
        provide: CategoriesService,
        useValue: { listEligible: async () => ({ categories: [{ id: 'c', name: 'Food' }] }) },
      },
    ],
  });
  const fixture = TestBed.createComponent(Budgets);
  await fixture.whenStable();
  fixture.detectChanges();
  const text = fixture.nativeElement.textContent as string;
  expect(text).toContain('Known spending subtotal');
  expect(text).toContain('8,000.00 RSD');
  expect(text).toContain('Incomplete:');
  expect(fixture.nativeElement.querySelector('[role="progressbar"]')).toBeNull();
  expect(text).not.toContain('remaining');
  expect(text).not.toContain('over budget');
});

it('ignores a previous month response when the month changes', async () => {
  let resolveOld!: (v: unknown) => void;
  const old = new Promise((resolve) => (resolveOld = resolve));
  const request = vi.fn().mockImplementation((path: string) => {
    if (path.includes('/planned-expenses?')) return Promise.resolve(emptyPlannedExpenses(path));
    return path.includes('2026-10')
      ? old
      : Promise.resolve({ month: path.includes('2026-12') ? '2026-12' : '2026-11', plans: [] });
  });
  TestBed.configureTestingModule({
    imports: [Budgets],
    providers: [
      provideRouter([]),
      {
        provide: Api,
        useValue: { selectedId: signal('h'), request, handleError: async () => 'error' },
      },
      { provide: Workspace, useValue: { load: vi.fn() } },
      { provide: CategoriesService, useValue: { listEligible: async () => ({ categories: [] }) } },
    ],
  });
  const fixture = TestBed.createComponent(Budgets);
  await fixture.whenStable();
  fixture.detectChanges();
  const input = fixture.nativeElement.querySelector('#budget-month') as HTMLInputElement;
  input.value = '2026-10';
  input.dispatchEvent(new Event('change'));
  input.value = '2026-12';
  input.dispatchEvent(new Event('change'));
  await fixture.whenStable();
  resolveOld({ month: '2026-10', plans: [{ id: 'old' }] });
  await Promise.resolve();
  await fixture.whenStable();
  fixture.detectChanges();
  expect(input.value).toBe('2026-12');
  expect(fixture.nativeElement.textContent).not.toContain('old');
});

it('keeps existing plans visible when category options fail', async () => {
  const budgets = {
    month: '2026-11',
    plans: [
      {
        id: 'p',
        month: '2026-11',
        categoryId: 'c',
        categoryName: 'Food',
        categoryStatus: 'archived',
        limitMinor: '0',
        actualMinor: '-100',
        remainingMinor: '100',
        overspentMinor: '0',
        utilizationBasisPoints: null,
        missingFxCount: 0,
      },
    ],
  };
  const request = vi.fn(async (url: string) =>
    url.includes('/planned-expenses?') ? emptyPlannedExpenses(url) : budgets,
  );
  TestBed.configureTestingModule({
    imports: [Budgets],
    providers: [
      provideRouter([]),
      {
        provide: Api,
        useValue: { selectedId: signal('h'), request, handleError: async () => 'error' },
      },
      { provide: Workspace, useValue: { load: vi.fn() } },
      {
        provide: CategoriesService,
        useValue: {
          listEligible: async () => {
            throw new Error('offline');
          },
        },
      },
    ],
  });
  const fixture = TestBed.createComponent(Budgets);
  await fixture.whenStable();
  fixture.detectChanges();
  const text = fixture.nativeElement.textContent as string;
  expect(text).toContain('Food');
  expect(text).toContain('−1.00 RSD');
  expect(text).toContain('No percentage for a zero limit.');
  expect(text).toContain('Budget categories are unavailable.');
  expect(fixture.nativeElement.querySelector('[aria-label="Edit budget Food"]')).not.toBeNull();
  expect(fixture.nativeElement.querySelector('[role="progressbar"]')).toBeNull();
});
