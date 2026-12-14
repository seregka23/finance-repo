import {
  afterNextRender,
  Component,
  effect,
  output,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  input,
  untracked,
  signal,
  TemplateRef,
  viewChild,
} from '@angular/core';
import {
  disabled,
  form,
  FormField,
  FormRoot,
  hidden,
  maxLength,
  required,
  validate,
} from '@angular/forms/signals';
import { MatButton } from '@angular/material/button';
import { MatDialog, MatDialogModule, MatDialogRef, MatDialogState } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { RouterLink } from '@angular/router';
import { Api, ApiError } from '../../../core/api';
import { Localization } from '../../../core/i18n/localization';
import {
  decimalToMinor,
  formatCalendarDate,
  formatMinor,
} from '../../../shared/formatters/formatters';
import { Account } from '../../accounts/account.model';
import { AccountsService } from '../../accounts/accounts.service';
import { CategoriesService, Category } from '../../categories/categories.service';

interface RecurringTransaction {
  type: 'expense' | 'income';
  version: number;
  disabledAt: string | null;
  id: string;
  title: string;
  accountId: string;
  accountName: string;
  categoryId: string;
  categoryName: string;
  amountMinor: string;
  currency: string;
  exchangeRate: string | null;
  dayOfMonth: number;
  nextDate: string;
  lastError: string | null;
}

type Choices =
  | { status: 'loading' | 'error' }
  | { status: 'ready'; accounts: Account[]; categories: Category[] };

const fields = { type: 'expense', title: '', accountId: '', categoryId: '', amount: '', day: '', rate: '' };
const lastErrors: Record<string, string> = {
  CREATOR_INACTIVE: 'The person who set up this recurring transaction no longer has access.',
  ACCOUNT_NOT_ELIGIBLE: 'The account is no longer available for expenses.',
  CATEGORY_NOT_ELIGIBLE: 'The category is no longer available for expenses.',
  INSUFFICIENT_FUNDS: 'There were not enough available funds in the account.',
};

function monthlyDay(value: string): number {
  return /^(?:0?[1-9]|[12][0-9]|3[01])$/.test(value.trim()) ? Number(value) : 0;
}

@Component({
  selector: 'app-recurring-transactions',
  imports: [
    FormField,
    FormRoot,
    MatButton,
    MatDialogModule,
    MatFormFieldModule,
    MatInput,
    RouterLink,
  ],
  templateUrl: './recurring-transactions.html',
  styleUrl: './recurring-transactions.css',
})
export class RecurringTransactions {
  readonly householdId = input.required<string>();
  readonly sourceRule = input<{id: string} | null>(null);
  readonly transactionOpened = output<string>();
  protected readonly editing = signal<RecurringTransaction | null>(null);
  protected readonly historyRule = signal<RecurringTransaction | null>(null);
  protected readonly history = signal<{id: string; transactionDate: string; type: string; amountMinor: string; currency: string; status: string}[]>([]);
  protected readonly historyLoading = signal(false);
  protected readonly historyError = signal('');
  protected readonly conflict = signal(false);
  private historyGeneration = 0;
  protected readonly i18n = inject(Localization);
  private readonly api = inject(Api);
  private readonly accountsService = inject(AccountsService);
  private readonly categoriesService = inject(CategoriesService);
  private readonly dialogs = inject(MatDialog);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly historyHeading = viewChild<ElementRef<HTMLElement>>('historyHeading');
  protected readonly hasCategories = computed(() => { const choices = this.choices(); return choices.status === 'ready' && choices.categories.length > 0; });
  private readonly heading = viewChild.required<ElementRef<HTMLElement>>('heading');
  private readonly editor = viewChild.required<TemplateRef<unknown>>('editor');
  private readonly confirmation = viewChild.required<TemplateRef<unknown>>('confirmation');
  private dialogRef: MatDialogRef<unknown> | null = null;
  protected readonly items = signal<RecurringTransaction[]>([]);
  protected readonly loading = signal(true);
  protected readonly loadError = signal('');
  protected readonly choices = signal<Choices>({ status: 'loading' });
  protected readonly accounts = computed(() => {
    const choices = this.choices();
    return choices.status === 'ready' ? choices.accounts : [];
  });
  protected readonly categories = computed(() => {
    const choices = this.choices();
    return choices.status === 'ready' ? choices.categories.filter(category => category.type === this.draft().type) : [];
  });
  protected readonly canCreate = computed(
    () =>
      !this.loading() &&
      !this.loadError() &&
      !this.busy() &&
      !!this.accounts().length &&
      this.hasCategories(),
  );
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly status = signal('');
  protected readonly stopping = signal<RecurringTransaction | null>(null);
  private readonly draft = signal(fields);
  private readonly account = computed(() =>
    this.accounts().find((account) => account.id === this.draft().accountId),
  );
  protected readonly currency = computed(() => this.account()?.currency);
  protected readonly needsRate = computed(() => !!this.currency() && this.currency() !== 'RSD');

  protected readonly ruleForm = form(
    this.draft,
    (path) => {
      for (const field of [
        path.type,
        path.title,
        path.accountId,
        path.categoryId,
        path.amount,
        path.day,
        path.rate,
      ]) {
        required(field);
        disabled(field, { when: () => this.busy() });
      }
      maxLength(path.title, 200);
      maxLength(path.rate, 80);
      hidden(path.rate, { when: () => !this.needsRate() });
      validate(path.title, ({ value }) =>
        value().trim() && !value().includes('\0') ? undefined : { kind: 'name' },
      );
      validate(path.amount, ({ value }) =>
        this.amountMinor(value()) ? undefined : { kind: 'amount' },
      );
      validate(path.day, ({ value }) => (monthlyDay(value()) ? undefined : { kind: 'day' }));
      validate(path.rate, ({ value }) => (this.fixedRate(value()) ? undefined : { kind: 'rate' }));
      validate(path.accountId, ({ value }) =>
        this.accounts().some((account) => account.id === value()) ? undefined : { kind: 'account' },
      );
      validate(path.categoryId, ({ value }) =>
        this.categories().some((category) => category.id === value())
          ? undefined
          : { kind: 'category' },
      );
    },
    {
      submission: {
        action: () => this.save(),
        onInvalid: (form) => {
          const invalid = [
            form.title(),
            form.accountId(),
            form.categoryId(),
            form.amount(),
            form.day(),
            form.rate(),
          ].find((field) => field.invalid());
          if (invalid)
            afterNextRender(() => invalid.focusBoundControl(), { injector: this.injector });
        },
      },
    },
  );

  constructor() {
    effect(() => {
      this.householdId();
      untracked(() => {
        this.historyGeneration++;
        this.dialogRef?.close();
        this.items.set([]);
        this.historyRule.set(null);
        this.history.set([]);
        this.historyLoading.set(false);
        this.historyError.set('');
        this.editing.set(null);
        this.error.set('');
        this.status.set('');
        this.busy.set(false);
        void this.load();
        void this.loadChoices();
      });
    });
    effect(() => {
      const source = this.sourceRule();
      if (source) void this.showHistory(source.id);
    });
    this.destroyRef.onDestroy(() => this.dialogRef?.close());
  }

  private active(householdId: string): boolean {
    return !this.destroyRef.destroyed && this.api.selectedId() === householdId;
  }

  private base(householdId: string): string {
    return `/households/${encodeURIComponent(householdId)}/recurring-transactions`;
  }

  protected async loadChoices(): Promise<void> {
    const id = this.householdId();
    this.choices.set({ status: 'loading' });
    try {
      const [{ accounts }, { categories }, income] = await Promise.all([
        this.accountsService.list(id),
        this.categoriesService.listEligible(id, 'expense'),
        this.categoriesService.listEligible(id, 'income'),
      ]);
      if (this.active(id)) {
        this.choices.set({
          status: 'ready',
          accounts: accounts.filter((account) => account.status === 'active'),
          categories: [...categories, ...income.categories],
        });
      }
    } catch (error) {
      if (!this.active(id)) return;
      if (error instanceof ApiError && error.status === 401) await this.api.handleError(error);
      if (this.active(id)) this.choices.set({ status: 'error' });
    }
  }

  protected async load(): Promise<void> {
    const id = this.householdId();
    this.loading.set(true);
    this.loadError.set('');
    try {
      const response = await this.api.request<{ items: RecurringTransaction[] }>(this.base(id));
      if (this.active(id)) this.items.set(response.items);
    } catch (error) {
      if (!this.active(id)) return;
      const message = await this.api.handleError(error);
      if (this.active(id)) this.loadError.set(message);
    } finally {
      if (this.active(id)) this.loading.set(false);
    }
  }

  protected lastError(code: string): string {
    return this.i18n.t(
      Object.hasOwn(lastErrors, code) ? lastErrors[code] : 'The expense could not be recorded.',
    );
  }

  protected date(value: string): string {
    return formatCalendarDate(value, this.i18n.locale());
  }

  protected money(value: string, currency: string): string {
    return formatMinor(value, currency, this.i18n.locale());
  }

  protected create(event: Event): void {
    if (this.dialogRef || !this.canCreate()) return;
    this.editing.set(null);
    const choices = this.choices();
    this.ruleForm().reset({...fields, type: choices.status === 'ready' && !choices.categories.some(c => c.type === 'expense') ? 'income' : 'expense'});
    this.open(event);
  }

  protected changeType(): void {
    if (!this.categories().some(c => c.id === this.draft().categoryId))
      this.ruleForm.categoryId().value.set('');
  }

  protected edit(event: Event, row: RecurringTransaction): void {
    if (this.dialogRef || row.disabledAt) return;
    this.editing.set(row);
    this.ruleForm().reset({type: row.type, title: row.title, accountId: row.accountId,
      categoryId: row.categoryId, amount: `${BigInt(row.amountMinor) / 100n}${new Intl.NumberFormat(this.i18n.locale()).formatToParts(1.1).find(part => part.type === 'decimal')?.value ?? '.'}${row.amountMinor.padStart(3, '0').slice(-2)}`,
      day: String(row.dayOfMonth), rate: row.exchangeRate ?? ''});
    this.open(event);
  }

  protected async reloadEditor(): Promise<void> {
    const row = this.editing();
    const id = this.householdId();
    if (!row) return;
    try {
      const fresh = await this.api.request<RecurringTransaction>(`${this.base(id)}/${encodeURIComponent(row.id)}`);
      if (!this.active(id)) return;
      this.editing.set(fresh);
      this.conflict.set(false);
      this.error.set('');
    } catch (error) {
      const message = await this.api.handleError(error);
      if (this.active(id)) this.error.set(message);
    }
  }

  protected async showHistory(ruleId: string): Promise<void> {
    const id = this.householdId();
    const generation = ++this.historyGeneration;
    this.historyRule.set(null);
    this.history.set([]);
    this.historyLoading.set(true);
    this.historyError.set('');
    try {
      const [rule, result] = await Promise.all([
        this.api.request<RecurringTransaction>(`${this.base(id)}/${encodeURIComponent(ruleId)}`),
        this.api.request<{transactions: {id: string; transactionDate: string; type: string; amountMinor: string; currency: string; status: string}[]}>(`${this.base(id)}/${encodeURIComponent(ruleId)}/transactions`),
      ]);
      if (this.active(id) && generation === this.historyGeneration) {
        this.historyRule.set(rule);
        this.history.set(result.transactions);
        afterNextRender(() => this.historyHeading()?.nativeElement.focus(), {injector: this.injector});
      }
    } catch (error) {
      const message = await this.api.handleError(error);
      if (this.active(id) && generation === this.historyGeneration) this.historyError.set(message);
    } finally {
      if (this.active(id) && generation === this.historyGeneration) this.historyLoading.set(false);
    }
  }

  protected confirmStop(event: Event, row: RecurringTransaction): void {
    if (!this.dialogRef) this.open(event, row);
  }

  private open(event: Event, row: RecurringTransaction | null = null): void {
    const id = this.householdId();
    if (!this.active(id)) return;
    const opener = event.currentTarget as HTMLButtonElement;
    this.error.set('');
    this.conflict.set(false);
    this.stopping.set(row);
    const ref = this.dialogs.open(row ? this.confirmation() : this.editor(), {
      role: row ? 'alertdialog' : 'dialog',
      autoFocus: row ? 'first-tabbable' : '#recurring-transaction-name',
      ariaModal: true,
      restoreFocus: false,
      width: '440px',
      maxWidth: 'calc(100vw - 32px)',
      maxHeight: '100dvh',
      closePredicate: () => !this.active(id) || !this.busy(),
    });
    this.dialogRef = ref;
    ref.afterClosed().subscribe(() => {
      this.dialogRef = null;
      if (!this.active(id)) return;
      this.stopping.set(null);
      const removed = row && !this.items().some((item) => item.id === row.id);
      (!removed && opener.isConnected ? opener : this.heading().nativeElement).focus();
    });
  }

  protected close(): void {
    this.dialogRef?.close();
  }

  private amountMinor(value: string): string | null {
    const amount = decimalToMinor(value, false, this.i18n.locale());
    return amount && amount !== '0' && BigInt(amount) <= BigInt(Number.MAX_SAFE_INTEGER)
      ? amount
      : null;
  }

  private fixedRate(value: string): string | null {
    const rate = value.trim().replace(',', '.');
    return rate.length <= 80 && /^\d+(?:\.\d+)?$/.test(rate) && /[1-9]/.test(rate) ? rate : null;
  }

  private async save(): Promise<void> {
    const { type, title, accountId, categoryId, amount, day, rate } = this.draft();
    const amountMinor = this.amountMinor(amount);
    const dayOfMonth = monthlyDay(day);
    const exchangeRate = this.needsRate() ? this.fixedRate(rate) : null;
    if (this.stopping() || !amountMinor || !dayOfMonth || (this.needsRate() && !exchangeRate))
      return;
    await this.mutate(async (id) => {
      const editing = this.editing();
      const rule = await this.api.request<RecurringTransaction>(editing ? `${this.base(id)}/${encodeURIComponent(editing.id)}` : this.base(id), editing ? 'PATCH' : 'POST', {
        type,
        ...(editing ? {version: editing.version} : {}),
        title: title.trim(),
        accountId,
        categoryId,
        amountMinor,
        dayOfMonth,
        ...(exchangeRate ? { exchangeRate } : {}),
      });
      if (this.active(id)) {
        this.items.update((items) => this.editing() ? items.map(item => item.id === rule.id ? rule : item) : [...items, rule]);
        if (this.historyRule()?.id === rule.id) this.historyRule.set(rule);
      }
    }, this.editing() ? 'Recurring transaction updated.' : 'Recurring transaction added.');
  }

  protected async stop(): Promise<void> {
    const row = this.stopping();
    if (!row) return;
    await this.mutate(async (id) => {
      await this.api.request(`${this.base(id)}/${encodeURIComponent(row.id)}`, 'DELETE');
      if (this.active(id)) {
        this.items.update((items) => items.filter((item) => item.id !== row.id));
        if (this.historyRule()?.id === row.id) void this.showHistory(row.id);
      }
    }, 'Recurring transaction stopped.');
  }

  private async mutate(action: (id: string) => Promise<void>, status: string): Promise<void> {
    const id = this.householdId();
    if (!this.active(id) || this.busy() || this.dialogRef?.getState() !== MatDialogState.OPEN)
      return;
    this.busy.set(true);
    this.error.set('');
    this.status.set('');
    try {
      await action(id);
      if (this.active(id)) {
        this.busy.set(false);
        this.close();
        this.status.set(status);
      }
    } catch (error) {
      if (!this.active(id)) return;
      const message = await this.api.handleError(error);
      if (this.active(id)) {
        this.error.set(error instanceof ApiError && error.status === 409 ? 'This rule changed. Reload its version, then retry saving your changes.' : message);
        this.conflict.set(error instanceof ApiError && error.status === 409);
      }
    } finally {
      if (this.active(id)) this.busy.set(false);
    }
  }
}
