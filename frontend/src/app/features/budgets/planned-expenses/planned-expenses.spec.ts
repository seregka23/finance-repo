import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { Api } from '../../../core/api';
import { PlannedExpenses } from './planned-expenses';

function summary(month: string, title: string, availableMinor: string | null) {
  return {
    month,
    items: [{ id: title, month, title, amountMinor: '1234' }],
    totalMinor: '1234',
    availableMinor,
    remainingMinor: availableMinor === null ? null : '-234',
  };
}

it('shows the active household and month, ignoring stale results and their forecasts', async () => {
  let finishOld!: (data: ReturnType<typeof summary>) => void;
  const old = new Promise<ReturnType<typeof summary>>((resolve) => (finishOld = resolve));
  const request = vi.fn((path: string) => {
    if (path.includes('/old/')) return old;
    const month = path.endsWith('2026-12') ? '2026-12' : '2026-11';
    return Promise.resolve(
      summary(
        month,
        month === '2026-12' ? 'December plan' : 'November plan',
        month === '2026-11' ? '1000' : null,
      ),
    );
  });
  TestBed.configureTestingModule({ providers: [{ provide: Api, useValue: { request } }] });
  const fixture = TestBed.createComponent(PlannedExpenses);
  fixture.componentRef.setInput('householdId', 'old');
  fixture.componentRef.setInput('month', '2026-11');
  await fixture.whenStable();
  expect(request).toHaveBeenCalledWith('/households/old/planned-expenses?month=2026-11');

  fixture.componentRef.setInput('householdId', 'current');
  await fixture.whenStable();
  const content = () => fixture.nativeElement.textContent as string;
  expect(content()).toContain('November plan');
  expect(content()).toContain('Estimated shortfall after planned expenses');
  expect(content()).toContain('2.34 RSD');

  fixture.componentRef.setInput('month', '2026-12');
  await fixture.whenStable();
  finishOld(summary('2026-11', 'Previous household plan', '1000'));
  await fixture.whenStable();
  expect(request).toHaveBeenCalledWith('/households/current/planned-expenses?month=2026-12');
  expect(content()).toContain('December plan');
  expect(content()).toContain('Balance estimates are available for the current month.');
  expect(content()).not.toContain('November plan');
  expect(content()).not.toContain('Previous household plan');
  expect(content()).not.toContain('Estimated shortfall after planned expenses');
});
