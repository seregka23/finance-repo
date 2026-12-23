import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  signal,
  TemplateRef,
  untracked,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, ValueChangeEvent } from '@angular/forms';
import { MatButton } from '@angular/material/button';
import { ErrorStateMatcher } from '@angular/material/core';
import { MatDialog, MatDialogModule, MatDialogRef, MatDialogState } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { filter, map, merge, takeUntil } from 'rxjs';
import { Api, ApiError, Members } from '../../core/api';
import { Localization } from '../../core/i18n/localization';
import { Workspace } from '../../core/workspace';
import { AccountsService } from '../accounts/accounts.service';
import { Account } from '../accounts/account.model';
import { CategoriesService, Category } from '../categories/categories.service';
import { Reserve, ReservesService } from '../reserves/reserves.service';
import { NgTemplateOutlet } from '@angular/common';
import { type FieldIssue } from '../../shared/ui/field-validation';
import { decimalToMinor, formatCalendarDate, formatMinor } from '../../shared/formatters/formatters';

type Kind = 'expense' | 'income' | 'transfer' | 'refund' | 'fee';
interface Row {
  id: string;
  type: Kind;
  transactionDate: string;
  status: 'posted' | 'void';
  version: number;
  authorMemberId: string;
  merchant: string | null;
  note: string | null;
  accountId?: string;
  categoryId?: string;
  amountMinor?: string;
  currency?: string;
  exchangeRate?: string | null;
  exchangeRateSource?: string | null;
  rsdEquivalentMinor?: string | null;
  fromAccountId?: string;
  toAccountId?: string;
  debitAmountMinor?: string;
  creditAmountMinor?: string;
  debitCurrency?: string;
  creditCurrency?: string;
  purchaseTransactionId?: string;
  parentTransactionId?: string;
  reserveFunding?: { reserveId: string; amountMinor: string } | null;
  fee?: {
    amountMinor: string;
    categoryId: string;
    exchangeRate: string | null;
    exchangeRateSource: string | null;
  } | null;
}
interface Page {
  transactions: Row[];
  nextCursor: string | null;
}
@Component({
  imports: [
    ReactiveFormsModule,
    RouterLink,
    NgTemplateOutlet,
    MatButton,
    MatDialogModule,
    MatFormFieldModule,
    MatInput,
  ],
  templateUrl: './transactions.html',
  styleUrl: './transactions.css',
})
export class Transactions {
  protected readonly api = inject(Api);
  protected readonly i18n = inject(Localization);
  private readonly accountsService = inject(AccountsService);
  private readonly reservesService = inject(ReservesService);
  private readonly categoriesService = inject(CategoriesService);
  private readonly workspace = inject(Workspace);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly dialogs = inject(MatDialog);
  private readonly destroyRef = inject(DestroyRef);
  private readonly creationDialog = viewChild.required<TemplateRef<unknown>>('creationDialog');
  private readonly pageHeading = viewChild.required<ElementRef<HTMLElement>>('pageHeading');
  private readonly addButton = viewChild('addButton', { read: ElementRef<HTMLButtonElement> });
  private readonly filterDateFrom = viewChild<ElementRef<HTMLInputElement>>('filterDateFrom');
  private readonly search = viewChild<ElementRef<HTMLInputElement>>('search');
  private dialogRef: MatDialogRef<unknown> | null = null;
  private readonly injector = inject(Injector);
  private discardOpener: HTMLElement | null = null;
  protected readonly discardPrompt = signal(false);
  protected readonly optionalOpen = signal(false);
  protected readonly fieldIssue = signal<FieldIssue | null>(null);
  private operation = 0;
  private pendingCreate = this.route.snapshot.queryParamMap.has('create');
  private readonly fb = inject(FormBuilder);
  protected readonly accounts = signal<Account[]>([]);
  protected readonly reserves = signal<Reserve[]>([]);
  protected readonly reserveLoadError = signal(false);
  protected readonly reserveLoaded = signal(false);
  protected readonly revisedAllocation = signal<string | null>(null);
  protected readonly eligibleReserves = computed(() =>
    this.reserves().filter(
      (r) =>
        r.status === 'active' &&
        r.accountId === this.formValue().accountId &&
        this.account(r.accountId)?.status === 'active',
    ),
  );
  protected readonly categories = signal<Category[]>([]);
  protected readonly members = signal<Members['members']>([]);
  protected readonly rows = signal<Row[]>([]);
  protected readonly cursor = signal<string | null>(null);
  protected readonly purchases = signal<Row[]>([]);
  protected readonly purchaseCursor = signal<string | null>(null);
  protected readonly loadError = signal('');
  protected readonly continuationError = signal(false);
  protected readonly exportError = signal('');
  protected readonly exporting = signal(false);
  private readonly initializing = signal(false);
  private readonly listLoading = signal(false);
  protected readonly loading = computed(() => this.initializing() || this.listLoading());
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly success = signal('');
  protected readonly selected = signal<Row | null>(null);
  protected readonly editing = signal(false);
  protected readonly review = signal<Row | null>(null);
  protected readonly active = computed(() => this.accounts().filter((a) => a.status === 'active'));
  protected readonly filters = this.fb.nonNullable.group({
    search: '',
    dateFrom: '',
    dateTo: '',
    type: '',
    categoryId: '',
    accountId: '',
    ownerMemberId: '',
    currency: '',
    status: '',
  });
  protected readonly form = this.fb.nonNullable.group({
    type: 'expense',
    transactionDate: '',
    accountId: '',
    categoryId: '',
    amount: '',
    exchangeRate: '',
    exchangeRateSource: '',
    merchant: '',
    note: '',
    fromAccountId: '',
    toAccountId: '',
    debitAmount: '',
    creditAmount: '',
    feeAmount: '',
    feeCategoryId: '',
    feeRate: '',
    feeRateSource: '',
    purchaseTransactionId: '',
    reserveId: '',
    reserveAmount: '',
  });
  protected readonly formValue = toSignal(
    this.form.valueChanges.pipe(map(() => this.form.getRawValue())),
    {
      initialValue: this.form.getRawValue(),
    },
  );
  protected readonly fieldErrorMatcher: ErrorStateMatcher = {
    isErrorState: (control) => {
      const issue = this.fieldIssue();
      return (
        !!issue && !!control && control === this.form.get(issue.field.slice('transaction-'.length))
      );
    },
  };
  private readonly appliedFilters = signal<Record<string, string>>({});
  private readonly filterValues = toSignal(this.filters.valueChanges, {
    initialValue: this.filters.getRawValue(),
  });
  protected readonly filtersOpen = signal(false);
  protected readonly dateRangeError = signal(false);
  protected readonly hasFilterValues = computed(() =>
    Object.values(this.filterValues()).some((value) => value?.trim()),
  );
  protected readonly appliedFilterDetails = computed(() => {
    const t = (key: string) => this.i18n.t(key);
    return Object.entries(this.appliedFilters()).map(([key, value]) => {
      switch (key) {
        case 'search':
          return { label: t('Search'), value };
        case 'dateFrom':
          return { label: t('From date'), value };
        case 'dateTo':
          return { label: t('To date'), value };
        case 'type':
          return { label: t('Type'), value: t(value) };
        case 'categoryId':
          return { label: t('Category'), value: this.category(value) };
        case 'accountId':
          return { label: t('Account'), value: this.account(value)?.name ?? value };
        case 'ownerMemberId':
          return {
            label: t('Owner'),
            value: value === 'household' ? t('Household') : this.member(value),
          };
        case 'currency':
          return { label: t('Currency'), value };
        default:
          return { label: t('Status'), value: t(value) };
      }
    });
  });
  private generation = 0;
  private detailGeneration = 0;
  private detailOpener: HTMLButtonElement | null = null;
  private listGeneration = 0;
  private purchaseGeneration = 0;
  private lastPayload = '';
  private key = '';
  constructor() {
    const accountId = this.form.controls.accountId;
    let previousAccountId = accountId.value;
    this.form.events.pipe(takeUntilDestroyed()).subscribe((event) => {
      if (!(event instanceof ValueChangeEvent)) return;
      const oldAccountId = previousAccountId;
      previousAccountId = accountId.value;
      // A full reset also restores both FX fields, so only reset them for an account edit.
      if (
        event.source === accountId &&
        this.account(oldAccountId)?.currency !== this.account(accountId.value)?.currency
      ) {
        this.form.patchValue({ exchangeRate: '', exchangeRateSource: '' });
      }
    });
    this.destroyRef.onDestroy(() => this.dialogRef?.close());
    effect((onCleanup) => {
      const id = this.api.selectedId();
      const g = ++this.generation;
      onCleanup(() => {
        this.generation++;
        this.detailGeneration++;
        this.listGeneration++;
        this.purchaseGeneration++;
      });
      untracked(() => this.cancelCreate(undefined, true));
      this.rows.set([]);
      this.accounts.set([]);
      this.categories.set([]);
      this.reserves.set([]);
      this.revisedAllocation.set(null);
      this.reserveLoaded.set(false);
      this.reserveLoadError.set(false);
      this.members.set([]);
      this.selected.set(null);
      this.discardPrompt.set(false);
      this.discardOpener = null;
      this.editing.set(false);
      this.error.set('');
      this.loadError.set('');
      this.continuationError.set(false);
      this.exportError.set('');
      this.exporting.set(false);
      this.initializing.set(false);
      this.listLoading.set(false);
      this.success.set('');
      this.busy.set(false);
      this.cursor.set(null);
      this.purchases.set([]);
      this.purchaseCursor.set(null);
      this.review.set(null);
      this.lastPayload = '';
      this.key = '';
      this.appliedFilters.set({});
      this.filtersOpen.set(false);
      this.dateRangeError.set(false);
      this.fieldIssue.set(null);
      this.form.reset();
      this.filters.reset();
      if (id) void this.initialize(id, g);
    });
  }
  private current(id: string, g: number) {
    return this.api.selectedId() === id && this.generation === g;
  }
  private async showError(e: unknown, id: string, g: number) {
    const message = await this.api.handleError(e);
    if (this.current(id, g)) this.error.set(message);
  }
  private base(id: string) {
    return `/households/${encodeURIComponent(id)}/transactions`;
  }
  private today(): string {
    const tz =
      this.api.session()?.households.find((h) => h.id === this.api.selectedId())?.timeZone ?? 'UTC';
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  }
  private async initialize(id: string, g: number) {
    this.initializing.set(true);
    try {
      void this.loadReserves(id, g);
      const [a, c, m] = await Promise.all([
        this.accountsService.list(id),
        this.categoriesService.list(id),
        this.accountsService.members(id),
      ]);
      if (!this.current(id, g)) return;
      this.accounts.set(a.accounts);
      this.categories.set(c.categories);
      this.members.set(m.members);
      await this.load(false, false);
      if (this.current(id, g) && this.pendingCreate) {
        this.pendingCreate = false;
        await this.router.navigate([], {
          relativeTo: this.route,
          queryParams: { create: null },
          queryParamsHandling: 'merge',
          replaceUrl: true,
        });
        // Let the shell finish its navigation focus before opening the dialog.
        setTimeout(() => {
          if (this.current(id, g)) this.create();
        });
      }
    } catch (e) {
      if (this.current(id, g)) {
        const message = await this.api.handleError(e);
        if (this.current(id, g)) this.loadError.set(message);
      }
    } finally {
      if (this.current(id, g)) this.initializing.set(false);
    }
  }
  private async loadReserves(id: string, g: number) {
    this.reserveLoadError.set(false);
    try {
      const result = await this.reservesService.list(id);
      if (this.current(id, g)) {
        this.reserves.set(result.reserves);
        this.reserveLoaded.set(true);
      }
    } catch {
      if (this.current(id, g)) {
        this.reserveLoaded.set(false);
        this.reserveLoadError.set(true);
      }
    }
  }
  protected retryReserves() {
    const id = this.api.selectedId();
    if (id) void this.loadReserves(id, this.generation);
  }
  protected retry() {
    const id = this.api.selectedId();
    if (id) void this.initialize(id, this.generation);
  }
  protected resetFilters(search: HTMLInputElement) {
    this.filters.reset();
    this.dateRangeError.set(false);
    this.filtersOpen.set(false);
    search.focus();
    // Reset invalidates pending exports even when only draft filters were edited.
    if (!Object.keys(this.appliedFilters()).length) {
      this.appliedFilters.set({});
      this.exportError.set('');
    }
    void this.load();
  }
  protected async load(more = false, apply = !more, event?: Event) {
    const id = this.api.selectedId();
    if (!id || (more && (!this.cursor() || this.loading()))) return;
    if (more && event?.currentTarget instanceof HTMLElement) {
      const rows = event.currentTarget
        .closest('section')
        ?.querySelectorAll<HTMLButtonElement>('.row-link');
      rows?.item(rows.length - 1)?.focus({ preventScroll: true });
    }
    if (apply) {
      const { dateFrom, dateTo } = this.filters.getRawValue();
      if (dateFrom && dateTo && dateFrom > dateTo) {
        this.dateRangeError.set(true);
        this.filtersOpen.set(true);
        afterNextRender(() => this.filterDateFrom()?.nativeElement.focus(), {
          injector: this.injector,
        });
        return;
      }
      this.dateRangeError.set(false);
    }
    const g = this.generation,
      n = ++this.listGeneration;
    this.listLoading.set(true);
    this.loadError.set('');
    this.continuationError.set(false);
    if (apply) {
      const next = Object.fromEntries(
        Object.entries(this.filters.getRawValue())
          .map(([key, value]) => [key, value.trim()])
          .filter(([, value]) => value),
      );
      const current = this.appliedFilters();
      if (JSON.stringify(next) !== JSON.stringify(current)) {
        this.appliedFilters.set(next);
        this.exportError.set('');
        this.rows.set([]);
      }
    }
    if (!more) this.cursor.set(null);
    const params = this.filterParams();
    params.set('limit', '50');
    if (more) params.set('cursor', this.cursor()!);
    try {
      const page = await this.api.request<Page>(`${this.base(id)}?${params}`);
      if (!this.current(id, g) || n !== this.listGeneration) return;
      this.rows.update((old) =>
        more
          ? [...old, ...page.transactions.filter((r) => !old.some((x) => x.id === r.id))]
          : page.transactions,
      );
      this.cursor.set(page.nextCursor);
    } catch (e) {
      if (this.current(id, g) && n === this.listGeneration) {
        const message = await this.api.handleError(e);
        if (this.current(id, g) && n === this.listGeneration) {
          this.continuationError.set(more);
          this.loadError.set(message);
        }
      }
    } finally {
      if (this.current(id, g) && n === this.listGeneration) this.listLoading.set(false);
    }
  }
  private filterParams(): URLSearchParams {
    return new URLSearchParams(this.appliedFilters());
  }
  protected async exportCsv() {
    const id = this.api.selectedId();
    if (!id || this.exporting()) return;
    const g = this.generation,
      filters = this.appliedFilters(),
      params = this.filterParams();
    this.exporting.set(true);
    try {
      const blob = await this.api.requestBlob(
        `${this.base(id)}/export${params.size ? '?' + params : ''}`,
      );
      if (!this.current(id, g)) return;
      if (blob.type.split(';')[0].trim().toLowerCase() !== 'text/csv') {
        if (filters === this.appliedFilters()) {
          this.exportError.set('The export response was not a CSV file. Please try again.');
        }
        return;
      }
      this.exportError.set('');
      const url = URL.createObjectURL(blob);
      try {
        const link = document.createElement('a');
        link.href = url;
        link.download = 'transactions.csv';
        document.body.appendChild(link);
        link.click();
        link.remove();
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 0);
      }
    } catch (e) {
      if (!this.current(id, g)) return;
      const message =
        e instanceof ApiError && e.status === 413 && e.code === 'EXPORT_TOO_LARGE'
          ? 'Export is too large. Narrow the filters and try again.'
          : await this.api.handleError(e);
      if (this.current(id, g) && filters === this.appliedFilters()) this.exportError.set(message);
    } finally {
      if (this.current(id, g)) this.exporting.set(false);
    }
  }
  protected async loadPurchases(more = false) {
    const id = this.api.selectedId();
    if (!id || (more && !this.purchaseCursor())) return;
    const g = this.generation,
      n = ++this.purchaseGeneration;
    const p = new URLSearchParams({ type: 'expense', status: 'posted', limit: '50' });
    if (more) p.set('cursor', this.purchaseCursor()!);
    try {
      const page = await this.api.request<Page>(`${this.base(id)}?${p}`);
      if (!this.current(id, g) || n !== this.purchaseGeneration) return;
      this.purchases.update((old) =>
        more
          ? [...old, ...page.transactions.filter((r) => !old.some((x) => x.id === r.id))]
          : page.transactions,
      );
      this.purchaseCursor.set(page.nextCursor);
    } catch (e) {
      if (this.current(id, g) && n === this.purchaseGeneration) {
        const message = await this.api.handleError(e);
        if (this.current(id, g) && n === this.purchaseGeneration) this.error.set(message);
      }
    }
  }
  protected account(id?: string) {
    return this.accounts().find((a) => a.id === id);
  }
  protected reserveName(id: string) {
    return this.reserves().find((r) => r.id === id)?.name ?? id;
  }
  protected category(id?: string) {
    return this.categories().find((c) => c.id === id)?.name ?? '—';
  }
  protected member(id: string) {
    return this.members().find((m) => m.id === id)?.email ?? this.i18n.t('Former member');
  }
  protected money(value?: string, currency?: string) {
    return value && currency ? formatMinor(value, currency, this.i18n.locale()) : '—';
  }
  protected minorToDecimal(value?: string) {
    if (!value) return '';
    const s = value.padStart(3, '0');
    return `${s.slice(0, -2)}.${s.slice(-2)}`;
  }
  protected date(value: string) {
    return formatCalendarDate(value, this.i18n.locale());
  }
  protected label(row: Row) {
    return row.merchant || this.category(row.categoryId) || this.i18n.t(row.type);
  }
  protected amount(row: Row) {
    if (row.type === 'transfer') {
      return `${this.money(row.debitAmountMinor, row.debitCurrency)} → ${this.money(row.creditAmountMinor, row.creditCurrency)}`;
    }
    const amount = this.money(row.amountMinor, row.currency);
    if (row.status !== 'posted' || amount === '—') return amount;
    return `${row.type === 'expense' || row.type === 'fee' ? '−' : '+'}${amount}`;
  }
  private focusPanel() {
    requestAnimationFrame(() => document.querySelector<HTMLElement>('.detail h2')?.focus());
  }
  protected create(event?: Event) {
    if (this.busy() || this.editing() || this.dialogRef || !this.active().length) return;
    this.optionalOpen.set(false);
    this.revisedAllocation.set(null);
    const opener = event?.currentTarget as HTMLButtonElement | undefined;
    this.detailGeneration++;
    this.selected.set(null);
    this.review.set(null);
    this.error.set('');
    this.fieldIssue.set(null);
    this.editing.set(true);
    const id = this.api.selectedId()!;
    const member = this.api.session()?.households.find((h) => h.id === id)?.memberId ?? '';
    let saved = '';
    try {
      saved = localStorage.getItem(`transaction-account:${id}:${member}`) ?? '';
    } catch {}
    const account = this.active().find((a) => a.id === saved) ?? this.active()[0];
    this.form.reset({
      type: { value: 'expense', disabled: false },
      transactionDate: this.today(),
      accountId: account.id,
      categoryId: '',
      amount: '',
      exchangeRate: '',
      exchangeRateSource: '',
      merchant: '',
      note: '',
      fromAccountId: account.id,
      toAccountId: '',
      debitAmount: '',
      creditAmount: '',
      feeAmount: '',
      feeCategoryId: '',
      feeRate: '',
      feeRateSource: '',
      purchaseTransactionId: { value: '', disabled: false },
      reserveId: '',
      reserveAmount: '',
    });
    const ref = this.dialogs.open(this.creationDialog(), {
      width: '540px',
      maxWidth: 'calc(100vw - 32px)',
      maxHeight: 'calc(100dvh - 32px)',
      ariaModal: true,
      autoFocus: 'first-heading',
      disableClose: true,
      restoreFocus: false,
      closeOnNavigation: false,
    });
    this.dialogRef = ref;
    const viewport = window.visualViewport;
    const fitViewport = () => {
      if (viewport && viewport.height < window.innerHeight) {
        ref.updateSize('540px', `${Math.max(0, viewport.height - 32)}px`);
        ref.updatePosition({ top: `${viewport.offsetTop + 16}px` });
      } else {
        ref.updateSize('540px', '');
        ref.updatePosition();
      }
    };
    viewport?.addEventListener('resize', fitViewport);
    viewport?.addEventListener('scroll', fitViewport);
    fitViewport();
    ref.afterClosed().subscribe(() => {
      viewport?.removeEventListener('resize', fitViewport);
      viewport?.removeEventListener('scroll', fitViewport);
    });
    merge(
      ref.backdropClick(),
      ref.keydownEvents().pipe(filter((key) => key.key === 'Escape' && !key.defaultPrevented)),
    )
      .pipe(takeUntil(ref.afterClosed()))
      .subscribe((dismissal) => this.cancelCreate(dismissal));
    ref.afterClosed().subscribe(() => {
      this.dialogRef = null;
      if (this.destroyRef.destroyed) return;
      const addButton = this.addButton()?.nativeElement;
      const fallback =
        addButton?.isConnected && !addButton.disabled
          ? addButton
          : this.pageHeading().nativeElement;
      (opener?.isConnected && !opener.disabled ? opener : fallback).focus();
    });
  }
  protected cancelCreate(event?: Event, force = false): void {
    event?.preventDefault();
    if (this.busy() && !force) return;
    if (!this.editing() || this.selected()) return;
    if (!force && this.discardPrompt()) {
      this.keepEditing();
      return;
    }
    if (!force && this.form.dirty) {
      this.discardOpener = document.activeElement as HTMLElement | null;
      this.discardPrompt.set(true);
      afterNextRender(() => document.getElementById('keep-transaction-draft')?.focus(), {
        injector: this.injector,
      });
      return;
    }
    this.discardPrompt.set(false);
    this.discardOpener = null;
    this.fieldIssue.set(null);
    this.form.reset();
    this.operation++;
    this.revisedAllocation.set(null);
    this.busy.set(false);
    this.editing.set(false);
    if (this.dialogRef?.getState() === MatDialogState.OPEN) this.dialogRef.close();
    this.error.set('');
  }
  protected cancelEdit(force = false): void {
    if (this.busy() || !this.editing() || !this.selected()) return;
    if (!force && this.form.dirty) {
      this.discardOpener = document.activeElement as HTMLElement | null;
      this.discardPrompt.set(true);
      afterNextRender(() => document.getElementById('keep-edit-draft')?.focus(), {
        injector: this.injector,
      });
      return;
    }
    this.discardPrompt.set(false);
    this.discardOpener = null;
    this.fieldIssue.set(null);
    this.form.reset();
    this.review.set(null);
    this.error.set('');
    this.editing.set(false);
    afterNextRender(() => document.getElementById('edit-transaction')?.focus(), {
      injector: this.injector,
    });
  }
  protected keepEditing() {
    this.discardPrompt.set(false);
    const opener = this.discardOpener;
    this.discardOpener = null;
    afterNextRender(
      () => {
        if (this.selected()) {
          if (!this.discardPrompt() && opener?.isConnected) opener.focus();
          return;
        }
        const heading = document.getElementById('create-transaction-heading');
        if (heading && !this.discardPrompt()) {
          const dialog = heading.closest('[role="dialog"]');
          (dialog?.contains(opener) ? opener : heading)?.focus();
        }
      },
      { injector: this.injector },
    );
  }
  protected closeDetails() {
    this.detailGeneration++;
    this.selected.set(null);
    const opener = this.detailOpener;
    this.detailOpener = null;
    afterNextRender(
      () => {
        const target =
          opener?.isConnected && !opener.disabled ? opener : this.search()?.nativeElement;
        target?.focus({ preventScroll: true });
        target?.scrollIntoView?.({ block: 'nearest' });
      },
      { injector: this.injector },
    );
  }
  protected async open(row: Row, event?: Event) {
    if (this.busy() || this.editing()) return;
    const id = this.api.selectedId();
    if (!id) return;
    const opener = event?.currentTarget;
    const g = this.generation,
      d = ++this.detailGeneration;
    try {
      const fresh = await this.api.request<Row>(`${this.base(id)}/${encodeURIComponent(row.id)}`);
      if (this.current(id, g) && d === this.detailGeneration) {
        if (opener instanceof HTMLButtonElement) {
          this.detailOpener = opener;
        }
        this.selected.set(fresh);
        this.editing.set(false);
        this.review.set(null);
        this.focusPanel();
      }
    } catch (e) {
      if (this.current(id, g) && d === this.detailGeneration) {
        const message = await this.api.handleError(e);
        if (this.current(id, g) && d === this.detailGeneration) this.error.set(message);
      }
    }
  }
  protected openParent(id: string) {
    const row = this.rows().find((r) => r.id === id);
    void this.open(
      row ?? {
        id,
        type: 'transfer',
        transactionDate: '',
        status: 'posted',
        version: 1,
        authorMemberId: '',
        merchant: null,
        note: null,
      },
    );
  }
  protected edit(row: Row) {
    if (this.busy() || this.editing() || row.type === 'fee') return;
    this.detailGeneration++;
    this.revisedAllocation.set(null);
    this.selected.set(row);
    this.fieldIssue.set(null);
    this.review.set(null);
    this.editing.set(true);
    this.form.reset({
      type: { value: row.type, disabled: true },
      transactionDate: row.transactionDate,
      accountId: row.accountId ?? '',
      categoryId: row.categoryId ?? '',
      amount: this.minorToDecimal(row.amountMinor),
      exchangeRate: row.exchangeRate ?? '',
      exchangeRateSource: row.exchangeRateSource ?? '',
      merchant: row.merchant ?? '',
      note: row.note ?? '',
      fromAccountId: row.fromAccountId ?? '',
      toAccountId: row.toAccountId ?? '',
      debitAmount: this.minorToDecimal(row.debitAmountMinor),
      creditAmount: this.minorToDecimal(row.creditAmountMinor),
      feeAmount: this.minorToDecimal(row.fee?.amountMinor),
      feeCategoryId: row.fee?.categoryId ?? '',
      feeRate: row.fee?.exchangeRate ?? '',
      feeRateSource: row.fee?.exchangeRateSource ?? '',
      purchaseTransactionId: { value: row.purchaseTransactionId ?? '', disabled: true },
      reserveId: row.reserveFunding?.reserveId ?? '',
      reserveAmount: this.minorToDecimal(row.reserveFunding?.amountMinor),
    });
    this.focusPanel();
    if (row.type === 'refund') void this.loadPurchases();
  }
  protected resetFunding() {
    this.form.patchValue({ reserveId: '', reserveAmount: '' });
    this.revisedAllocation.set(null);
  }
  protected fundingChanged() {
    this.form.controls.reserveAmount.setValue('');
    this.revisedAllocation.set(null);
  }
  protected clearRevision() {
    this.revisedAllocation.set(null);
  }
  protected useRevisedAllocation() {
    const v = this.revisedAllocation();
    if (v === null) return;
    const amount = decimalToMinor(this.form.controls.amount.value, false, this.i18n.locale());
    if (amount === null) {
      this.revisedAllocation.set(null);
      return;
    }
    const capped = BigInt(v) > BigInt(amount) ? amount : v;
    if (capped === '0') this.resetFunding();
    else {
      this.form.controls.reserveAmount.setValue(this.minorToDecimal(capped));
      this.revisedAllocation.set(null);
    }
    afterNextRender(
      () =>
        document
          .getElementById(capped === '0' ? 'transaction-reserveId' : 'transaction-reserveAmount')
          ?.focus(),
      { injector: this.injector },
    );
    this.error.set('');
    this.fieldIssue.set(null);
  }
  protected kindChanged() {
    this.resetFunding();
    if (this.form.controls.type.value === 'refund') void this.loadPurchases();
  }
  protected archivedCategory(id?: string) {
    return this.categories().some((c) => c.id === id && c.status === 'archived');
  }
  protected eligible(type: string | undefined) {
    return this.categories().filter((c) => c.status === 'active' && c.type === type);
  }
  protected purchase() {
    this.formValue();
    return this.purchases().find((p) => p.id === this.form.controls.purchaseTransactionId.value);
  }
  protected inheritedPurchase() {
    return this.purchase() ?? (this.selected()?.type === 'refund' ? this.selected() : null);
  }
  protected resetMatchingDestination() {
    const { fromAccountId, toAccountId } = this.form.controls;
    if (fromAccountId.value === toAccountId.value) toAccountId.setValue('');
  }
  protected hasFieldIssue(field: string): boolean {
    return this.fieldIssue()?.field === 'transaction-' + field;
  }
  private invalid(field: keyof Transactions['form']['controls'], message: string): void {
    if (
      !this.selected() &&
      [
        'reserveId',
        'reserveAmount',
        'merchant',
        'note',
        'exchangeRate',
        'exchangeRateSource',
      ].includes(field)
    ) {
      this.optionalOpen.set(true);
    }
    const issue = { field: 'transaction-' + field, message };
    this.fieldIssue.set(issue);
    afterNextRender(
      () => {
        if (this.fieldIssue() !== issue) return;
        const control = document.getElementById(issue.field);
        control?.focus({ preventScroll: true });
        control?.scrollIntoView?.({ block: 'nearest' });
      },
      { injector: this.injector },
    );
  }
  protected async save() {
    if (this.busy() || this.review() || this.discardPrompt()) return;
    this.error.set('');
    this.fieldIssue.set(null);
    const id = this.api.selectedId();
    if (!id) return;
    const v = this.form.getRawValue(),
      row = this.selected();
    if (row?.reserveFunding && !this.reserveLoaded()) {
      this.error.set('Reserve options are unavailable. Retry before editing this transaction.');
      return;
    }
    const amount = (s: string) => decimalToMinor(s, false, this.i18n.locale());
    const positive = (s: string | null) =>
      s !== null && BigInt(s) > 0n && BigInt(s) <= BigInt(Number.MAX_SAFE_INTEGER);
    const rate = (value: string) => {
      const normalized = /^(ru|sr)(-|$)/i.test(this.i18n.locale())
        ? value.trim().replace(',', '.')
        : value.trim();
      return normalized.length <= 80 &&
        /^\d+(?:\.\d+)?$/.test(normalized) &&
        /[1-9]/.test(normalized)
        ? normalized
        : null;
    };
    const account = this.account(v.accountId),
      from = this.account(v.fromAccountId),
      to = this.account(v.toAccountId);
    let body: Record<string, unknown>;
    const common = {
      transactionDate: v.transactionDate,
      merchant: v.merchant.trim() || null,
      note: v.note.trim() || null,
    };
    if (!v.transactionDate) return this.invalid('transactionDate', 'Enter a date.');
    if (v.type === 'transfer') {
      const d = amount(v.debitAmount),
        c = amount(v.creditAmount),
        f = v.feeAmount ? amount(v.feeAmount) : null;
      if (!from || from.status !== 'active')
        return this.invalid('fromAccountId', 'Choose an active source account.');
      if (!to || to.status !== 'active')
        return this.invalid('toAccountId', 'Choose an active destination account.');
      if (from.id === to.id)
        return this.invalid('toAccountId', 'Choose a different destination account.');
      if (!positive(d))
        return this.invalid('debitAmount', 'Enter a valid debit amount greater than zero.');
      if (!positive(c))
        return this.invalid('creditAmount', 'Enter a valid credit amount greater than zero.');
      if (from.currency === to.currency && d !== c)
        return this.invalid(
          'creditAmount',
          'For a same-currency transfer, enter the same debit and credit amounts.',
        );
      const feeRate = from.currency === 'RSD' ? null : rate(v.feeRate);
      if (v.feeAmount) {
        if (!positive(f))
          return this.invalid('feeAmount', 'Enter a valid fee amount greater than zero.');
        if (!this.eligible('expense').some((x) => x.id === v.feeCategoryId))
          return this.invalid('feeCategoryId', 'Choose an active fee category.');
        if (from.currency !== 'RSD') {
          if (!v.feeRate.trim()) return this.invalid('feeRate', 'Enter the fee exchange rate.');
          if (!feeRate)
            return this.invalid(
              'feeRate',
              'Enter a valid exchange rate greater than zero, up to 80 characters.',
            );
          if (!v.feeRateSource.trim())
            return this.invalid('feeRateSource', 'Enter the rate source.');
          if (v.feeRateSource.trim().length > 200)
            return this.invalid('feeRateSource', 'Enter a rate source up to 200 characters.');
        }
      }
      body = {
        type: 'transfer',
        ...common,
        fromAccountId: from.id,
        toAccountId: to.id,
        debitAmountMinor: d,
        creditAmountMinor: c,
        debitCurrency: from.currency,
        creditCurrency: to.currency,
        fee: v.feeAmount
          ? {
              amountMinor: f,
              categoryId: v.feeCategoryId,
              exchangeRate: feeRate,
              exchangeRateSource: from.currency === 'RSD' ? null : v.feeRateSource.trim(),
            }
          : null,
      };
    } else if (v.type === 'refund') {
      const purchase = this.purchase();
      const currency = purchase?.currency ?? (row?.type === 'refund' ? row.currency : undefined);
      const a = amount(v.amount);
      if (!currency || !v.purchaseTransactionId)
        return this.invalid('purchaseTransactionId', 'Choose a posted purchase.');
      if (!account || account.status !== 'active')
        return this.invalid('accountId', 'Choose an active account.');
      if (account.currency !== currency)
        return this.invalid('accountId', 'Choose an account in the purchase currency.');
      if (!positive(a)) return this.invalid('amount', 'Enter a valid amount greater than zero.');
      body = {
        type: 'refund',
        ...common,
        purchaseTransactionId: v.purchaseTransactionId,
        accountId: account.id,
        amountMinor: a,
      };
    } else {
      const a = amount(v.amount);
      if (!account || account.status !== 'active')
        return this.invalid('accountId', 'Choose an active account.');
      if (!positive(a)) return this.invalid('amount', 'Enter a valid amount greater than zero.');
      if (!this.eligible(v.type).some((x) => x.id === v.categoryId))
        return this.invalid('categoryId', 'Choose an active category.');
      const rawRate = account.currency === 'RSD' ? '' : v.exchangeRate.trim();
      const exchangeRate = rawRate ? rate(rawRate) : null;
      const exchangeRateSource =
        account.currency === 'RSD' ? null : v.exchangeRateSource.trim() || null;
      if (rawRate && !exchangeRate)
        return this.invalid(
          'exchangeRate',
          'Enter a valid exchange rate greater than zero, up to 80 characters.',
        );
      if (exchangeRateSource && !rawRate)
        return this.invalid('exchangeRate', 'Enter the exchange rate.');
      if (exchangeRate && !exchangeRateSource)
        return this.invalid('exchangeRateSource', 'Enter the rate source.');
      if (exchangeRateSource && exchangeRateSource.length > 200)
        return this.invalid('exchangeRateSource', 'Enter a rate source up to 200 characters.');
      let funding: { reserveId: string; amountMinor: string } | undefined;
      if (v.type === 'expense' && v.reserveId) {
        const f = amount(v.reserveAmount);
        if (!this.eligibleReserves().some((r) => r.id === v.reserveId))
          return this.invalid('reserveId', 'Choose a reserve belonging to this account.');
        if (!positive(f) || !a || BigInt(f!) > BigInt(a))
          return this.invalid(
            'reserveAmount',
            'Enter a valid reserve amount up to the transaction amount.',
          );
        funding = { reserveId: v.reserveId, amountMinor: f! };
      }
      body = {
        type: v.type,
        ...(funding ? { reserveFunding: funding } : {}),
        ...common,
        accountId: account.id,
        categoryId: v.categoryId,
        amountMinor: a,
        currency: account.currency,
        exchangeRate,
        exchangeRateSource,
      };
    }
    if (common.merchant && common.merchant.length > 200)
      return this.invalid('merchant', 'Enter a merchant name up to 200 characters.');
    if (common.note && common.note.length > 2000)
      return this.invalid('note', 'Enter a note up to 2,000 characters.');
    const serialized = JSON.stringify(body);
    if (serialized !== this.lastPayload) {
      this.key = crypto.randomUUID();
      this.lastPayload = serialized;
    }
    const g = this.generation;
    const operation = this.operation;
    const submit = document.getElementById(
      row ? 'transaction-edit-save' : 'transaction-create-save',
    );
    const restoreFocus = document.activeElement === submit;
    let failed = false;
    this.busy.set(true);
    this.error.set('');
    try {
      const saved = await this.api.request<Row>(
        row ? `${this.base(id)}/${encodeURIComponent(row.id)}` : this.base(id),
        row ? 'PATCH' : 'POST',
        row ? { ...body, version: row.version } : body,
        row ? undefined : { 'Idempotency-Key': this.key },
      );
      if (!this.current(id, g) || operation !== this.operation) return;
      try {
        const member = this.api.session()?.households.find((h) => h.id === id)?.memberId ?? '';
        localStorage.setItem(
          `transaction-account:${id}:${member}`,
          v.type === 'transfer' ? v.fromAccountId : v.accountId,
        );
      } catch {}
      if (!row) this.cancelCreate(undefined, true);
      this.selected.set(saved);
      this.revisedAllocation.set(null);
      this.editing.set(false);
      this.lastPayload = '';
      this.success.set('Transaction saved.');
      void this.workspace.load(id);
      await this.load(false, false);
    } catch (e) {
      if (!this.current(id, g) || operation !== this.operation) return;
      failed = true;
      if (
        e instanceof ApiError &&
        e.code === 'RESERVE_INSUFFICIENT_FUNDS' &&
        e.availableReserveMinor !== undefined &&
        this.form.controls.reserveId.value === v.reserveId &&
        this.form.controls.reserveAmount.value === v.reserveAmount &&
        this.form.controls.amount.value === v.amount &&
        this.form.controls.accountId.value === v.accountId &&
        this.form.controls.type.value === v.type
      ) {
        this.revisedAllocation.set(e.availableReserveMinor);
        if (this.dialogRef?.getState() === MatDialogState.OPEN) {
          this.invalid(
            'reserveAmount',
            'The reserve balance changed. Review the available amount.',
          );
        } else {
          this.error.set('The reserve balance changed. Review the available amount.');
        }
      } else if (
        row &&
        e instanceof ApiError &&
        ['VERSION_CONFLICT', 'REFUND_CONFLICT'].includes(e.code)
      ) {
        try {
          const fresh = await this.api.request<Row>(
            `${this.base(id)}/${encodeURIComponent(row.id)}`,
          );
          if (this.current(id, g) && fresh.version !== row.version) {
            this.review.set(fresh);
            this.error.set('This transaction changed. Review the current version before retrying.');
          } else if (this.current(id, g)) {
            const message = await this.api.handleError(e);
            if (this.current(id, g)) this.error.set(message);
          }
        } catch {
          await this.showError(e, id, g);
        }
      } else await this.showError(e, id, g);
    } finally {
      if (this.current(id, g) && operation === this.operation) {
        this.busy.set(false);
        if (failed && restoreFocus && !this.fieldIssue()) {
          afterNextRender(
            () => {
              if (
                !this.current(id, g) ||
                operation !== this.operation ||
                !this.editing() ||
                (document.activeElement !== document.body && document.activeElement !== submit)
              )
                return;
              const target = this.review()
                ? (document.getElementById('transaction-conflict-acknowledge') ??
                  document.getElementById('transaction-conflict-review'))
                : submit;
              target?.focus();
            },
            { injector: this.injector },
          );
        }
      }
    }
  }
  protected acknowledge() {
    const r = this.review();
    if (r && r.status === 'posted') {
      this.selected.set(r);
      this.review.set(null);
      this.error.set('');
    }
  }
  protected async voidRow(row: Row) {
    if (this.busy() || !confirm(this.i18n.t('Void this transaction?'))) return;
    const id = this.api.selectedId();
    if (!id) return;
    const g = this.generation;
    this.busy.set(true);
    try {
      const saved = await this.api.request<Row>(
        `${this.base(id)}/${encodeURIComponent(row.id)}/void`,
        'POST',
        { version: row.version },
      );
      if (this.current(id, g)) {
        this.selected.set(saved);
        this.success.set('Transaction voided.');
        void this.workspace.load(id);
        await this.load(false, false);
      }
    } catch (e) {
      if (this.current(id, g)) {
        if (e instanceof ApiError && ['VERSION_CONFLICT', 'REFUND_CONFLICT'].includes(e.code)) {
          const fresh = await this.api
            .request<Row>(`${this.base(id)}/${encodeURIComponent(row.id)}`)
            .catch(() => null);
          if (!fresh) {
            if (this.current(id, g)) this.error.set('Unable to load the current transaction.');
            return;
          }
          if (this.current(id, g) && fresh.version !== row.version) {
            this.selected.set(fresh);
            this.error.set('This transaction changed. Review the current version before retrying.');
          } else await this.showError(e, id, g);
        } else await this.showError(e, id, g);
      }
    } finally {
      if (this.current(id, g)) this.busy.set(false);
    }
  }
}
