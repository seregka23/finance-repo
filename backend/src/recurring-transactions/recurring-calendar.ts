import { monthDateRange } from '../finance/calendar.js';

function inMonth(month: string, dayOfMonth: number): string {
  const { endDate } = monthDateRange(month);
  const day = Math.min(dayOfMonth, Number(endDate.slice(8)));
  return `${month}-${String(day).padStart(2, '0')}`;
}

export function nextMonthlyDate(date: string, dayOfMonth: number): string {
  const [year, month] = date.split('-').map(Number);
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const period = `${String(nextYear).padStart(4, '0')}-${String(nextMonth).padStart(2, '0')}`;
  return inMonth(period, dayOfMonth);
}

export function firstMonthlyDate(today: string, dayOfMonth: number): string {
  const current = inMonth(today.slice(0, 7), dayOfMonth);
  return current >= today ? current : nextMonthlyDate(today, dayOfMonth);
}
