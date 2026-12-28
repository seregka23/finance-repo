import {
  afterNextRender,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  Injector,
  signal,
  viewChild,
  viewChildren,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormArray, FormBuilder, ReactiveFormsModule, ValueChangeEvent } from '@angular/forms';
import { MatButton } from '@angular/material/button';
import { MatCard } from '@angular/material/card';
import { MatCheckbox } from '@angular/material/checkbox';
import { ErrorStateMatcher } from '@angular/material/core';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { MatRadioButton, MatRadioGroup } from '@angular/material/radio';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Api, ApiError } from '../../core/api';
import { Localization } from '../../core/i18n/localization';
import { Workspace } from '../../core/workspace';
import { Account } from '../accounts/account.model';
import { AccountsService } from '../accounts/accounts.service';
import { CategoriesService, Category } from '../categories/categories.service';
import { FieldValidation, type FieldIssue } from '../../shared/ui/field-validation';
import { decimalToMinor, formatMinor } from '../../shared/formatters/formatters';

type Source = 'sms' | 'screenshot' | 'receipt';
type ConfirmationMode = 'post' | 'attach';
type Kind = 'expense' | 'income' | 'transfer' | 'refund';
interface Item {
  name: string | null;
  quantity: string | null;
  unitPriceMinor: string | null;
  amountMinor: string | null;
}
interface Extracted {
  type: Kind | null;
  status: 'posted' | 'pending' | 'unknown' | 'declined';
  date: string | null;
  amountMinor: string | null;
  currency: string | null;
  merchant: string | null;
  recipient: string | null;
  feeMinor: string | null;
  purchaseAmountMinor: string | null;
  purchaseCurrency: string | null;
  debitAmountMinor: string | null;
  debitCurrency: string | null;
  items: Item[];
}
interface Summary {
  id: string;
  status: string;
  sourceType: Source;
  transactionId: string | null;
  createdAt: string;
}
interface Draft extends Summary {
  draft: Extracted;
  categoryDecision: { categoryId: string | null };
  reviewFlags: string[];
  suggestedAccountId: string | null;
  possibleDuplicates: {
    id: string;
    transactionDate: string;
    amountMinor: string;
    currency: string;
    merchant: string | null;
  }[];
}
interface Expense {
  id: string;
  transactionDate: string;
  amountMinor?: string;
  currency?: string;
  merchant: string | null;
  status: string;
}
interface ExpensePage {
  transactions: Expense[];
  nextCursor: string | null;
}

@Component({
  imports: [
    ReactiveFormsModule,
    RouterLink,
    NgTemplateOutlet,
    FieldValidation,
    MatButton,
    MatCard,
    MatCheckbox,
    MatFormFieldModule,
    MatInput,
    MatRadioButton,
    MatRadioGroup,
  ],
  templateUrl: './import-review.html',
  styleUrl: './import-review.css',
})
export class ImportReview {
  protected readonly api = inject(Api);
  protected readonly i18n = inject(Localization);
  private readonly accountsService = inject(AccountsService);
  private readonly categoriesService = inject(CategoriesService);
  private readonly workspace = inject(Workspace);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly fb = inject(FormBuilder);
  private readonly injector = inject(Injector);
  protected readonly accounts = signal<Account[]>([]);
  protected readonly categories = signal<Category[]>([]);
  protected readonly drafts = signal<Summary[]>([]);
  protected readonly current = signal<Draft | null>(null);
  protected readonly expenses = signal<Expense[]>([]);
  protected readonly expenseCursor = signal<string | null>(null);
  protected readonly attachmentOptions = computed(() => {
    const matches = this.current()?.possibleDuplicates ?? [];
    const matchIds = new Set(matches.map((match) => match.id));
    return [...matches, ...this.expenses().filter((expense) => !matchIds.has(expense.id))];
  });
  protected readonly busy = signal(false);
  protected readonly loading = signal(false);
  protected readonly error = signal('');
  protected readonly fieldIssue = signal<FieldIssue | null>(null);
  protected readonly canAttach = computed(() => {
    const draft = this.current();
    return draft?.sourceType === 'receipt' && (!draft.draft.type || draft.draft.type === 'expense');
  });
  protected readonly retryKind = signal<'load' | 'preview' | ''>('');
  protected readonly success = signal('');
  protected readonly active = computed(() => this.accounts().filter((a) => a.status === 'active'));
  protected readonly source = this.fb.nonNullable.group({ sourceType: 'sms' as Source, text: '' });
  protected readonly form = this.fb.nonNullable.group({
    type: '' as Kind | '',
    date: '',
    accountId: '',
    fromAccountId: '',
    toAccountId: '',
    amount: '',
    debitAmount: '',
    creditAmount: '',
    categoryId: '',
    merchant: '',
    note: '',
    exchangeRate: '',
    exchangeRateSource: '',
    fee: '',
    feeCategoryId: '',
    feeRate: '',
    feeRateSource: '',
    purchaseTransactionId: '',
    existingExpenseId: '',
    settlementConfirmed: false,
    confirmationMode: '' as ConfirmationMode | '',
  });
  protected readonly items = new FormArray<ReturnType<ImportReview['itemGroup']>>([]);
  protected readonly fieldErrorMatcher: ErrorStateMatcher = {
    isErrorState: (control) => {
      const field = this.fieldIssue()?.field.slice('import-'.length);
      if (!field || !control) return false;
      if (field === 'source-text') return control === this.source.controls.text;
      const item = /^item-(.+)-(\d+)$/.exec(field);
      return item
        ? control === this.items.at(Number(item[2]))?.get(item[1])
        : control === this.form.get(field);
    },
  };
  private readonly fileInputs = viewChildren<ElementRef<HTMLInputElement>>('sourceFile');
  private readonly postChoice = viewChild<MatRadioButton>('postChoice');
  private readonly settlementChoice = viewChild<MatCheckbox>('settlementChoice');
  private file: File | null = null;
  private lastSource: object | null = null;
  private generation = 0;
  private pendingDraft = this.route.snapshot.queryParamMap.get('draft');
  private readonly intentHousehold = this.api.selectedId();
  private returnedReview = this.router.currentNavigation()?.extras.info as unknown;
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
    effect((cleanup) => {
      const id = this.api.selectedId();
      const g = ++this.generation;
      if (id !== this.intentHousehold) {
        this.pendingDraft = null;
        this.returnedReview = undefined;
      }
      cleanup(() => {
        this.generation++;
      });
      this.accounts.set([]);
      this.categories.set([]);
      this.drafts.set([]);
      this.current.set(null);
      this.expenses.set([]);
      this.expenseCursor.set(null);
      this.file = null;
      this.lastSource = null;
      const preset = this.route.snapshot.queryParamMap.get('source');
      this.source.reset({
        sourceType: preset === 'screenshot' || preset === 'receipt' ? preset : 'sms',
        text: '',
      });
      this.items.clear();
      this.form.reset();
      this.fieldIssue.set(null);
      this.error.set('');
      this.retryKind.set('');
      this.success.set('');
      this.busy.set(false);
      this.loading.set(false);
      if (id) void this.initialize(id, g);
    });
  }
  private valid(id: string, g: number) {
    return this.api.selectedId() === id && this.generation === g;
  }
  private base(id: string) {
    return `/households/${encodeURIComponent(id)}/imports`;
  }
  private async report(e: unknown, id: string, g: number) {
    const messages: Record<string, string> = {
      EXTRACTION_NOT_CONFIGURED: 'Recognition is not configured. Enter the transaction manually.',
      EXTRACTION_UNREADABLE: 'The source could not be read. Try clearer text or another image.',
      EXTRACTION_UNAVAILABLE:
        'Recognition is unavailable. Try again or enter the transaction manually.',
      EXTRACTION_INVALID_RESPONSE:
        'Recognition could not interpret this source. Try another image or enter manually.',
      IMPORT_CONFLICT:
        'This draft cannot be confirmed as submitted. Reload it and review the details.',
      IMPORT_NOT_FOUND: 'This draft was not found. Return to the saved drafts list.',
    };
    const message =
      e instanceof ApiError && messages[e.code] ? messages[e.code] : await this.api.handleError(e);
    if (this.valid(id, g)) this.error.set(message);
  }
  protected async initialize(id = this.api.selectedId()!, g = this.generation) {
    if (!id) return;
    this.loading.set(true);
    this.error.set('');
    this.retryKind.set('');
    try {
      const [a, c, d] = await Promise.all([
        this.accountsService.list(id),
        this.categoriesService.list(id),
        this.api.request<{ drafts: Summary[] }>(this.base(id)),
      ]);
      if (!this.valid(id, g)) return;
      this.accounts.set(a.accounts);
      this.categories.set(c.categories);
      this.drafts.set(d.drafts);
      await this.loadExpenses(false, id, g);
      const pending = this.pendingDraft;
      this.pendingDraft = null;
      if (pending && this.valid(id, g)) {
        void this.router.navigate([], {
          relativeTo: this.route,
          queryParams: { draft: null },
          queryParamsHandling: 'merge',
          replaceUrl: true,
        });
        await this.open(pending);
      }
    } catch (e) {
      if (this.valid(id, g)) {
        this.retryKind.set('load');
        await this.report(e, id, g);
      }
    } finally {
      if (this.valid(id, g)) this.loading.set(false);
    }
  }
  protected async loadExpenses(more = false, id = this.api.selectedId()!, g = this.generation) {
    if (!id || (more && !this.expenseCursor())) return;
    const cursor = more ? `&cursor=${encodeURIComponent(this.expenseCursor()!)}` : '';
    const page = await this.api.request<ExpensePage>(
      `/households/${encodeURIComponent(id)}/transactions?type=expense&status=posted&limit=50${cursor}`,
    );
    if (this.valid(id, g)) {
      this.expenses.set(more ? [...this.expenses(), ...page.transactions] : page.transactions);
      this.expenseCursor.set(page.nextCursor);
    }
  }
  protected async moreExpenses() {
    const id = this.api.selectedId();
    if (!id) return;
    const g = this.generation;
    try {
      await this.loadExpenses(true);
    } catch (e) {
      await this.report(e, id, g);
    }
  }
  protected retry() {
    if (this.retryKind() === 'preview') void this.preview(true);
    else if (this.retryKind() === 'load') void this.initialize();
  }
  protected sourceChanged() {
    if (this.source.controls.sourceType.value === 'sms') this.file = null;
  }
  protected fileChanged(event: Event) {
    const changed = event.target as HTMLInputElement;
    this.file = changed.files?.[0] ?? null;
    this.fileInputs().forEach(({ nativeElement }) => {
      if (nativeElement !== changed) nativeElement.value = '';
    });
    this.fieldIssue.set(null);
    this.error.set('');
  }
  protected async preview(retry = false) {
    const id = this.api.selectedId();
    if (!id || this.busy()) return;
    this.fieldIssue.set(null);
    const g = this.generation,
      v = this.source.getRawValue();
    if (!retry && v.sourceType === 'sms' && !v.text.trim()) {
      return this.invalid('source-text', 'Enter a bank message.');
    }
    if (
      !retry &&
      v.sourceType !== 'sms' &&
      (!this.file ||
        !['image/jpeg', 'image/png', 'image/webp'].includes(this.file.type) ||
        this.file.size > 1048576)
    ) {
      const selectedFile = this.fileInputs().find(
        ({ nativeElement }) => nativeElement.files?.length,
      );
      return this.invalid(
        selectedFile?.nativeElement.id.slice('import-'.length) ?? 'source-image',
        'Choose a JPEG, PNG or WebP image no larger than 1 MiB.',
      );
    }
    this.busy.set(true);
    this.error.set('');
    this.retryKind.set('');
    this.success.set('');
    try {
      let body: object;
      if (retry && this.lastSource) body = this.lastSource;
      else if (v.sourceType === 'sms') body = { sourceType: 'sms', text: v.text };
      else {
        const file = this.file!;
        const base64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onerror = () => reject(new Error('Unable to read image'));
          reader.onload = () => resolve(String(reader.result).split(',')[1]);
          reader.readAsDataURL(file);
        });
        if (!this.valid(id, g)) return;
        body = { sourceType: v.sourceType, mimeType: file.type, base64 };
      }
      this.lastSource = body;
      const draft = await this.api.request<Draft>(`${this.base(id)}/preview`, 'POST', body);
      if (!this.valid(id, g)) return;
      this.file = null;
      this.lastSource = null;
      this.source.controls.text.setValue('');
      this.fileInputs().forEach((input) => (input.nativeElement.value = ''));
      this.populate(draft);
      void this.refreshDrafts(id, g).catch(() => {});
    } catch (e) {
      if (this.valid(id, g)) {
        this.retryKind.set('preview');
        await this.report(e, id, g);
      }
    } finally {
      if (this.valid(id, g)) this.busy.set(false);
    }
  }
  private async refreshDrafts(id: string, g: number) {
    const result = await this.api.request<{ drafts: Summary[] }>(this.base(id));
    if (this.valid(id, g)) this.drafts.set(result.drafts);
  }
  protected async open(draftId: string) {
    const id = this.api.selectedId();
    if (!id || this.busy()) return;
    const g = this.generation;
    this.busy.set(true);
    this.error.set('');
    this.success.set('');
    try {
      const d = await this.api.request<Draft>(`${this.base(id)}/${encodeURIComponent(draftId)}`);
      if (this.valid(id, g)) {
        this.populate(d);
        if (this.restoreReview(d, id)) this.returnedReview = undefined;
      }
    } catch (e) {
      if (this.valid(id, g)) await this.report(e, id, g);
    } finally {
      if (this.valid(id, g)) this.busy.set(false);
    }
  }
  private decimal(value: string | null | undefined) {
    if (!value) return '';
    const n = BigInt(value);
    return `${n / 100n}.${String(n % 100n).padStart(2, '0')}`;
  }
  private itemGroup(i?: Item) {
    return this.fb.nonNullable.group({
      name: i?.name ?? '',
      quantity: i?.quantity ?? '',
      unitPrice: this.decimal(i?.unitPriceMinor),
      amount: this.decimal(i?.amountMinor),
    });
  }
  protected addItem() {
    this.items.push(this.itemGroup());
  }
  protected removeItem(i: number) {
    this.items.removeAt(i);
  }
  private populate(d: Draft) {
    this.current.set(d);
    this.fieldIssue.set(null);
    const x = d.draft;
    this.form.reset({
      type: x.type ?? '',
      date: x.date ?? '',
      accountId: d.suggestedAccountId ?? '',
      fromAccountId: d.suggestedAccountId ?? '',
      toAccountId: '',
      amount: this.decimal(x.debitAmountMinor ?? x.amountMinor),
      debitAmount: this.decimal(x.debitAmountMinor ?? x.amountMinor),
      creditAmount: '',
      categoryId: d.categoryDecision.categoryId ?? '',
      merchant: x.merchant ?? x.recipient ?? '',
      note: '',
      exchangeRate: '',
      exchangeRateSource: '',
      fee: this.decimal(x.feeMinor),
      feeCategoryId: '',
      feeRate: '',
      feeRateSource: '',
      purchaseTransactionId: '',
      existingExpenseId: '',
      settlementConfirmed: false,
      confirmationMode: d.possibleDuplicates.length ? '' : 'post',
    });
    this.items.clear();
    for (const item of x.items) this.items.push(this.itemGroup(item));
    this.focusReviewHeading(d.id);
  }
  protected async addAccount(): Promise<void> {
    const householdId = this.api.selectedId();
    const draft = this.current();
    if (!householdId || !draft || this.busy()) return;
    const review = this.snapshot(householdId, draft);
    try {
      const navigated = await this.router.navigate(['/accounts'], {
        queryParams: { create: 1, importDraft: draft.id },
        info: review,
      });
      if (!navigated) this.error.set('Something went wrong. Please try again.');
    } catch {
      this.error.set('Something went wrong. Please try again.');
    }
  }
  private snapshot(householdId: string, draft: Draft) {
    return {
      householdId,
      draftId: draft.id,
      duplicates: JSON.stringify(draft.possibleDuplicates),
      form: this.form.getRawValue(),
      items: this.items.getRawValue(),
    };
  }
  private restoreReview(draft: Draft, householdId: string): boolean {
    const review = this.returnedReview as ReturnType<ImportReview['snapshot']> | undefined;
    if (!review || review.householdId !== householdId || review.draftId !== draft.id) return false;
    if (draft.status !== 'pending') return true;
    const form = { ...review.form };
    if (!form.accountId && draft.suggestedAccountId && this.account(draft.suggestedAccountId)) {
      form.accountId = draft.suggestedAccountId;
    }
    for (const field of ['accountId', 'fromAccountId', 'toAccountId'] as const) {
      if (form[field] && !this.account(form[field])) form[field] = '';
    }
    if (review.duplicates !== JSON.stringify(draft.possibleDuplicates)) {
      form.confirmationMode = draft.possibleDuplicates.length ? '' : 'post';
      form.existingExpenseId = '';
    } else if (
      form.existingExpenseId &&
      !this.attachmentOptions().some((item) => item.id === form.existingExpenseId)
    ) {
      form.existingExpenseId = '';
    }
    this.form.reset(form);
    this.items.clear();
    for (const item of review.items) {
      const group = this.itemGroup();
      group.setValue(item);
      this.items.push(group);
    }
    return true;
  }
  private focusReviewHeading(id: string) {
    afterNextRender(
      () => {
        if (this.current()?.id === id) document.getElementById('review-heading')?.focus();
      },
      { injector: this.injector },
    );
  }
  protected flagLabel(flag: string): string {
    const labels: Record<string, string> = {
      REVIEW_REQUIRED: 'Review required',
      DECLINED: 'Transaction declined',
      PENDING_SETTLEMENT: 'Settlement pending',
      STATUS_UNKNOWN: 'Settlement status unknown',
      MISSING_ESSENTIALS: 'Some essential details are missing',
      TRANSFER_DETAILS_REQUIRED: 'Transfer details need review',
      REFUND_LINK_REQUIRED: 'Choose the original purchase',
    };
    return this.i18n.t(labels[flag] ?? 'Review these recognized details carefully.');
  }
  protected eligible(type: string) {
    return this.categories().filter((c) => c.status === 'active' && c.type === type);
  }
  protected account(id: string) {
    return this.active().find((a) => a.id === id);
  }
  protected money(amount: string | null, currency: string | null) {
    return amount && currency ? formatMinor(amount, currency, this.i18n.locale()) : '—';
  }
  protected resetMatchingDestination() {
    const { fromAccountId, toAccountId } = this.form.controls;
    if (fromAccountId.value === toAccountId.value) toAccountId.setValue('');
  }
  protected describeField(field: string): string {
    const id = 'import-' + field;
    return this.fieldIssue()?.field === id ? id + '-error' : '';
  }
  private invalid(field: string, message: string): void {
    const issue = { field: 'import-' + field, message };
    this.fieldIssue.set(issue);
    afterNextRender(
      () => {
        if (this.fieldIssue() !== issue) return;
        const control = document.getElementById(issue.field);
        if (field === 'decision-post') this.postChoice()?.focus({ preventScroll: true });
        else if (field === 'settlementConfirmed') this.settlementChoice()?.focus();
        else control?.focus({ preventScroll: true });
        control?.scrollIntoView?.({ block: 'nearest' });
      },
      { injector: this.injector },
    );
  }
  protected async confirm() {
    const id = this.api.selectedId(),
      d = this.current();
    if (!id || !d || this.busy() || d.status !== 'pending' || d.draft.status === 'declined') return;
    this.error.set('');
    this.fieldIssue.set(null);
    const g = this.generation,
      v = this.form.getRawValue();
    const mode = v.confirmationMode;
    if (!mode)
      return this.invalid(
        'decision-post',
        this.canAttach()
          ? 'Choose how to handle this possible duplicate.'
          : 'Confirm that you want to post this as a separate transaction.',
      );
    if (
      mode === 'attach' &&
      (!this.canAttach() || !this.attachmentOptions().some((p) => p.id === v.existingExpenseId))
    ) {
      return this.invalid('existingExpenseId', 'Choose an existing expense.');
    }
    const minor = (s: string) => decimalToMinor(s, false, this.i18n.locale());
    const positive = (s: string | null) =>
      s !== null && BigInt(s) > 0n && BigInt(s) <= BigInt(Number.MAX_SAFE_INTEGER);
    let body: object;
    if (mode === 'attach') {
      body = { mode, transactionId: v.existingExpenseId };
    } else {
      if (!v.type) return this.invalid('type', 'Choose a transaction type.');
      if ((d.draft.type === 'transfer' || d.draft.type === 'refund') && v.type !== d.draft.type)
        return this.invalid('type', 'Choose the recognized transaction type.');
      if (!v.date) return this.invalid('date', 'Enter a date.');
      const common = {
        transactionDate: v.date,
        merchant: v.merchant.trim() || null,
        note: v.note.trim() || null,
      };
      let transaction: object;
      if (v.type === 'transfer') {
        const from = this.account(v.fromAccountId),
          to = this.account(v.toAccountId),
          debit = minor(v.debitAmount),
          credit = minor(v.creditAmount),
          fee = v.fee ? minor(v.fee) : null;
        if (!from) return this.invalid('fromAccountId', 'Choose an active source account.');
        if (!to) return this.invalid('toAccountId', 'Choose an active destination account.');
        if (from.id === to.id)
          return this.invalid('toAccountId', 'Choose a different destination account.');
        if (!positive(debit))
          return this.invalid('debitAmount', 'Enter a valid debit amount greater than zero.');
        if (!positive(credit))
          return this.invalid('creditAmount', 'Enter a valid credit amount greater than zero.');
        if (from.currency === to.currency && debit !== credit)
          return this.invalid(
            'creditAmount',
            'For a same-currency transfer, enter the same debit and credit amounts.',
          );
        if (v.fee) {
          if (!positive(fee))
            return this.invalid('fee', 'Enter a valid fee amount greater than zero.');
          if (!this.eligible('expense').some((c) => c.id === v.feeCategoryId))
            return this.invalid('feeCategoryId', 'Choose an active fee category.');
          if (from.currency !== 'RSD') {
            if (!v.feeRate.trim()) return this.invalid('feeRate', 'Enter the fee exchange rate.');
            if (!v.feeRateSource.trim())
              return this.invalid('feeRateSource', 'Enter the rate source.');
          }
        }
        transaction = {
          type: 'transfer',
          ...common,
          fromAccountId: from.id,
          toAccountId: to.id,
          debitAmountMinor: debit,
          creditAmountMinor: credit,
          debitCurrency: from.currency,
          creditCurrency: to.currency,
          fee: v.fee
            ? {
                amountMinor: fee,
                categoryId: v.feeCategoryId,
                exchangeRate: from.currency === 'RSD' ? null : v.feeRate.trim(),
                exchangeRateSource: from.currency === 'RSD' ? null : v.feeRateSource.trim(),
              }
            : null,
        };
      } else {
        const account = this.account(v.accountId),
          amount = minor(v.amount);
        if (!account) return this.invalid('accountId', 'Choose an active account.');
        if (!positive(amount))
          return this.invalid('amount', 'Enter a valid amount greater than zero.');
        if (v.type === 'refund') {
          const purchase = this.expenses().find((x) => x.id === v.purchaseTransactionId);
          if (!purchase) return this.invalid('purchaseTransactionId', 'Choose a posted purchase.');
          if (purchase.currency !== account.currency)
            return this.invalid('accountId', 'Choose an account in the purchase currency.');
          transaction = {
            type: 'refund',
            ...common,
            purchaseTransactionId: purchase.id,
            accountId: account.id,
            amountMinor: amount,
          };
        } else {
          if (!this.eligible(v.type).some((c) => c.id === v.categoryId))
            return this.invalid('categoryId', 'Choose an active category.');
          const exchangeRate = account.currency === 'RSD' ? null : v.exchangeRate.trim() || null;
          const exchangeRateSource =
            account.currency === 'RSD' ? null : v.exchangeRateSource.trim() || null;
          if (exchangeRateSource && !exchangeRate)
            return this.invalid('exchangeRate', 'Enter the exchange rate.');
          if (exchangeRate && !exchangeRateSource)
            return this.invalid('exchangeRateSource', 'Enter the rate source.');
          transaction = {
            type: v.type,
            ...common,
            accountId: account.id,
            categoryId: v.categoryId,
            amountMinor: amount,
            currency: account.currency,
            exchangeRate,
            exchangeRateSource,
          };
        }
      }
      body = { mode, transaction, settlementConfirmed: v.settlementConfirmed };
    }
    const lines = [];
    for (const [i, item] of this.items.getRawValue().entries()) {
      const unit = item.unitPrice ? minor(item.unitPrice) : null;
      const amount = item.amount ? minor(item.amount) : null;
      if (!item.name.trim()) return this.invalid('item-name-' + i, 'Enter an item name.');
      if (item.quantity && !/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(item.quantity))
        return this.invalid(
          'item-quantity-' + i,
          'Enter a quantity with up to six decimal places.',
        );
      if (item.unitPrice && unit === null)
        return this.invalid('item-unitPrice-' + i, 'Enter a valid unit price.');
      if (item.amount && amount === null)
        return this.invalid('item-amount-' + i, 'Enter a valid line total.');
      lines.push({
        name: item.name.trim(),
        quantity: item.quantity || null,
        unitPriceMinor: unit,
        amountMinor: amount,
      });
    }
    if (mode === 'post' && d.draft.status !== 'posted' && !v.settlementConfirmed)
      return this.invalid('settlementConfirmed', 'Confirm settlement before posting.');
    this.busy.set(true);
    this.error.set('');
    try {
      const result = await this.api.request<{ transactionId: string }>(
        `${this.base(id)}/${encodeURIComponent(d.id)}/confirm`,
        'POST',
        { ...body, items: lines },
      );
      if (!this.valid(id, g)) return;
      this.current.set({ ...d, status: 'confirmed', transactionId: result.transactionId });
      this.success.set('Import confirmed.');
      this.focusReviewHeading(d.id);
      void this.workspace.load(id);
      await this.refreshDrafts(id, g);
    } catch (e) {
      if (this.valid(id, g)) await this.report(e, id, g);
    } finally {
      if (this.valid(id, g)) this.busy.set(false);
    }
  }
}
