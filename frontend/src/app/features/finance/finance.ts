import { formatCalendarDate, formatMinor } from '../../shared/formatters/formatters';
import { Localization } from '../../core/i18n/localization';
import {
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  OnDestroy,
  TemplateRef,
  viewChild,
  signal,
  untracked,
} from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Api } from '../../core/api';
import { Workspace } from '../../core/workspace';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { MatButton } from '@angular/material/button';
import { MatCard } from '@angular/material/card';
import { MatDialog, MatDialogModule, MatDialogRef, MatDialogState } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { CategoriesService, Category } from '../categories/categories.service';
import { AccountsService } from '../accounts/accounts.service';

interface Balance {
  currency: string;
  balanceMinor: string;
  reservedMinor: string;
  availableMinor: string;
}
interface Flow {
  incomeMinor: string;
  expenseMinor: string;
  netMinor: string;
}
interface Totals extends Flow {
  missingFxCount: number;
  originalCurrencies: (Flow & { currency: string })[];
}
interface Recent {
  id: string;
  transactionDate: string;
  type: string;
  merchant: string | null;
  categoryName: string | null;
  amountMinor: string | null;
  currency: string | null;
  accountName: string | null;
  toAccountName?: string | null;
  creditAmountMinor?: string | null;
  creditCurrency?: string | null;
}
interface Dashboard {
  month: string;
  totals: Totals;
  balances: Balance[];
  recentTransactions: Recent[];
}
interface Breakdown {
  name: string | null;
  expenseMinor: string;
  missingFxCount: number;
}
interface Monthly {
  month: string;
  monthTransactionCount: number;
  matchedTransactionCount: number;
  totals: Totals;
  balances: Balance[];
  byCategory: (Breakdown & { categoryId: string })[];
  byMerchant: Breakdown[];
}
@Component({
  imports: [
    RouterLink,
    ReactiveFormsModule,
    MatButton,
    MatCard,
    MatDialogModule,
    MatFormFieldModule,
    MatInput,
  ],
  templateUrl: './finance.html',
  styleUrl: './finance.css',
})
export class Finance implements OnDestroy {
  protected readonly i18n = inject(Localization);
  protected readonly api = inject(Api);
  protected zero(currency: string): string {
    return formatMinor('0', currency, this.i18n.locale());
  }
  protected readonly workspace = inject(Workspace);
  private readonly route = inject(ActivatedRoute);
  protected readonly page = this.route.snapshot.data['page'] as string;
  protected readonly household = computed(
    () => this.api.session()?.households.find((h) => h.id === this.api.selectedId()) ?? null,
  );
  protected readonly month = computed(() =>
    new Intl.DateTimeFormat(this.i18n.locale(), {
      month: 'long',
      year: 'numeric',
      timeZone: this.household()?.timeZone ?? 'UTC',
    }).format(new Date()),
  );
  private readonly categoriesService = inject(CategoriesService);
  private readonly fb = inject(FormBuilder);
  protected readonly filters = this.fb.nonNullable.group({
    month: '',
    categoryId: '',
    merchant: '',
  });
  private readonly accountsService = inject(AccountsService);
  protected readonly manualEntry = signal<'loading' | 'available' | 'no-account' | 'error'>(
    'loading',
  );
  protected readonly dashboard = signal<Dashboard | null>(null);
  protected readonly report = signal<Monthly | null>(null);
  protected readonly reportLoading = signal(false);
  protected readonly reportError = signal('');
  protected readonly categories = signal<Category[]>([]);
  protected readonly categoryError = signal(false);
  protected readonly applied = signal(false);
  private generation = 0;
  private request = 0;
  private categoryRequest = 0;
  private appliedValues = { month: '', categoryId: '', merchant: '' };
  protected date(value: string) {
    return formatCalendarDate(value, this.i18n.locale());
  }
  protected monthTitle(value: string) {
    return new Intl.DateTimeFormat(this.i18n.locale(), {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(value + '-01T00:00:00Z'));
  }
  protected money(v: string | null | undefined, currency: string | null | undefined) {
    return v != null && currency ? formatMinor(v, currency, this.i18n.locale()) : '—';
  }
  private base(id: string) {
    return `/households/${encodeURIComponent(id)}`;
  }
  private current(id: string, g: number, n: number) {
    return this.api.selectedId() === id && this.generation === g && this.request === n;
  }
  private async loadReport(id: string, g: number) {
    const n = ++this.request;
    this.reportLoading.set(true);
    this.reportError.set('');
    this.dashboard.set(null);
    this.report.set(null);
    const p = new URLSearchParams();
    if (this.page === 'Reports') {
      for (const [k, v] of Object.entries(this.appliedValues)) if (v.trim()) p.set(k, v.trim());
    }
    try {
      if (this.page === 'Dashboard') {
        const data = await this.api.request<Dashboard>(`${this.base(id)}/dashboard`);
        if (this.current(id, g, n)) this.dashboard.set(data);
      } else {
        const data = await this.api.request<Monthly>(
          `${this.base(id)}/reports/monthly${p.size ? '?' + p : ''}`,
        );
        if (this.current(id, g, n)) {
          this.report.set(data);
          if (!this.appliedValues.month) {
            this.filters.controls.month.setValue(data.month);
            this.appliedValues.month = data.month;
          }
        }
      }
    } catch (e) {
      const message = await this.api.handleError(e);
      if (this.current(id, g, n)) this.reportError.set(message);
    } finally {
      if (this.current(id, g, n)) this.reportLoading.set(false);
    }
  }
  private async loadCategories(id: string, g: number) {
    const n = ++this.categoryRequest;
    this.categoryError.set(false);
    try {
      const c = await this.categoriesService.list(id);
      if (this.api.selectedId() === id && this.generation === g && this.categoryRequest === n)
        this.categories.set(c.categories);
    } catch {
      if (this.api.selectedId() === id && this.generation === g && this.categoryRequest === n)
        this.categoryError.set(true);
    }
  }
  protected retryCategories() {
    const id = this.api.selectedId();
    if (id) void this.loadCategories(id, this.generation);
  }
  protected retryReport() {
    const id = this.api.selectedId();
    if (id) void this.loadReport(id, this.generation);
  }
  protected apply() {
    const v = this.filters.getRawValue();
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(v.month)) {
      this.reportError.set('Choose a valid month.');
      return;
    }
    this.appliedValues = v;
    this.applied.set(!!(v.categoryId || v.merchant.trim()));
    this.retryReport();
  }
  protected reset() {
    this.filters.patchValue({ categoryId: '', merchant: '' });
    this.apply();
  }
  private readonly dialogs = inject(MatDialog);
  private readonly destroyRef = inject(DestroyRef);
  private readonly heading = viewChild.required<ElementRef<HTMLElement>>('heading');
  private readonly chooser = viewChild.required<TemplateRef<unknown>>('chooser');
  private dialogRef: MatDialogRef<unknown> | null = null;
  private accountRequest = 0;
  constructor() {
    effect((onCleanup) => {
      const id = this.api.selectedId(),
        g = ++this.generation;
      onCleanup(() => {
        this.generation++;
        this.request++;
        this.categoryRequest++;
      });
      untracked(() => this.close());
      this.dashboard.set(null);
      this.report.set(null);
      this.reportError.set('');
      this.categories.set([]);
      this.categoryError.set(false);
      this.reportLoading.set(false);
      this.applied.set(false);
      this.appliedValues = { month: '', categoryId: '', merchant: '' };
      this.filters.reset();
      if (id) {
        void this.loadReport(id, g);
        if (this.page === 'Reports') void this.loadCategories(id, g);
      }
    });
  }
  protected open(event: Event): void {
    if (this.dialogRef) return;
    const opener = event.currentTarget as HTMLButtonElement;
    const ref = this.dialogs.open(this.chooser(), {
      width: '540px',
      maxWidth: 'calc(100vw - 32px)',
      ariaModal: true,
      autoFocus: 'first-heading',
      delayFocusTrap: false,
      restoreFocus: false,
      closeOnNavigation: false,
    });
    this.dialogRef = ref;
    ref.afterClosed().subscribe(() => {
      this.dialogRef = null;
      if (this.destroyRef.destroyed) return;
      (opener.isConnected ? opener : this.heading().nativeElement).focus();
    });
    void this.loadManualEntry();
  }
  protected async loadManualEntry(): Promise<void> {
    const id = this.api.selectedId();
    if (!id) return;
    const generation = this.generation;
    const request = ++this.accountRequest;
    this.manualEntry.set('loading');
    try {
      const { accounts } = await this.accountsService.list(id);
      if (
        this.api.selectedId() === id &&
        this.generation === generation &&
        request === this.accountRequest
      ) {
        this.manualEntry.set(
          accounts.some((account) => account.status === 'active') ? 'available' : 'no-account',
        );
      }
    } catch {
      if (
        this.api.selectedId() === id &&
        this.generation === generation &&
        request === this.accountRequest
      )
        this.manualEntry.set('error');
    }
  }
  protected close(): void {
    if (this.dialogRef?.getState() === MatDialogState.OPEN) this.dialogRef.close();
  }
  ngOnDestroy(): void {
    this.generation++;
    this.close();
  }
}
