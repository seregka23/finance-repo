import { createAccountForm, createAdjustmentForm } from './account-forms';
import { Localization } from '../../core/i18n/localization';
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
  viewChildren,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ReactiveFormsModule } from '@angular/forms';
import { MatButton } from '@angular/material/button';
import { ErrorStateMatcher } from '@angular/material/core';
import { MatDialog, MatDialogModule, MatDialogRef, MatDialogState } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Api, ApiError, Members } from '../../core/api';
import { AccountsService } from './accounts.service';
import type { Account, AccountInput, Movement } from './account.model';
import {
  decimalToMinor,
  formatMinor,
  formatCalendarDate,
} from '../../shared/formatters/formatters';
import { Workspace } from '../../core/workspace';
import { map } from 'rxjs';

const editorFields = [
  'name',
  'ownerMemberId',
  'bankName',
  'cardLastFour',
  'opening',
  'date',
] as const;

@Component({
  imports: [
    ReactiveFormsModule,
    RouterLink,
    MatButton,
    MatDialogModule,
    MatFormFieldModule,
    MatInput,
  ],
  templateUrl: './accounts.html',
  styleUrl: './accounts.css',
})
export class Accounts {
  protected readonly i18n = inject(Localization);
  protected readonly api = inject(Api);
  private readonly service = inject(AccountsService);
  private readonly workspace = inject(Workspace);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly dialogs = inject(MatDialog);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly editor = viewChild.required<TemplateRef<unknown>>('editor');
  private readonly heading = viewChild.required<ElementRef<HTMLElement>>('heading');
  private readonly historyHeading = viewChild<ElementRef<HTMLElement>>('historyHeading');
  private readonly statusFilter = viewChild<ElementRef<HTMLSelectElement>>('statusFilter');
  private readonly accountButtons = viewChildren('accountButton', {
    read: ElementRef<HTMLButtonElement>,
  });
  private readonly addButton = viewChild('addButton', { read: ElementRef<HTMLButtonElement> });
  private editorRef: MatDialogRef<unknown> | null = null;
  protected readonly editorMode = signal<'create' | 'edit' | null>(null);
  protected readonly editing = computed(() => this.editorMode() === 'edit');
  private pendingCreate = this.route.snapshot.queryParamMap.has('create');
  private importReview = this.router.currentNavigation()?.extras.info;
  private readonly importHousehold = this.api.selectedId();
  protected readonly rows = signal<Account[]>([]);
  protected readonly members = signal<Members['members']>([]);
  protected readonly selected = signal<Account | null>(null);
  protected readonly movements = signal<Movement[]>([]);
  protected readonly cursor = signal<string | null>(null);
  protected readonly status = signal<'all' | 'active' | 'archived'>('all');
  protected readonly filtered = computed(() =>
    this.rows().filter((a) => this.status() === 'all' || a.status === this.status()),
  );
  protected readonly loading = signal(false);
  protected readonly historyLoading = signal(false);
  protected readonly historyError = signal('');
  protected readonly loadError = signal('');
  protected readonly error = signal('');
  protected readonly success = signal('');
  protected readonly busy = signal(false);
  protected readonly conflict = signal<'reload' | Account | null>(null);
  protected readonly adjustmentReview = signal(false);
  protected readonly format = (value: string, currency: string) =>
    formatMinor(value, currency, this.i18n.locale());
  protected dateOnly(value: string): string {
    return formatCalendarDate(value, this.i18n.locale());
  }
  protected readonly form = createAccountForm(this.today());
  private readonly formValue = toSignal(
    this.form.valueChanges.pipe(map(() => this.form.getRawValue())),
    { initialValue: this.form.getRawValue() },
  );
  private readonly editorSubmitted = signal(false);
  private readonly openingMinor = computed(() =>
    decimalToMinor(this.formValue().opening, false, this.i18n.locale()),
  );
  protected readonly editorErrors = computed(() => {
    if (!this.editorSubmitted()) return {};
    const values = this.formValue();
    const name = values.name.trim();
    const bankName = values.bankName.trim();
    const opening = this.openingMinor();
    return {
      name: !name
        ? 'Enter an account name.'
        : name.length > 100
          ? 'Enter an account name of at most 100 characters.'
          : undefined,
      ownerMemberId: this.inactiveOwner(values.ownerMemberId)
        ? 'Choose an active owner or Household.'
        : undefined,
      bankName:
        bankName.length > 100
          ? 'Enter a bank name of at most 100 characters.'
          : !bankName && values.cardLastFour
            ? 'Enter a bank name for these card digits.'
            : undefined,
      cardLastFour:
        (bankName || values.cardLastFour) && !/^\d{4}$/.test(values.cardLastFour)
          ? 'Enter exactly four card digits.'
          : undefined,
      opening: this.editing()
        ? undefined
        : opening === null
          ? 'Enter a valid opening balance with at most two decimal places.'
          : BigInt(opening) > BigInt(Number.MAX_SAFE_INTEGER)
            ? 'Enter a smaller opening balance.'
            : undefined,
      date:
        !this.editing() &&
        (!/^\d{4}-\d{2}-\d{2}$/.test(values.date) || values.date.startsWith('0000-'))
          ? 'Enter a valid opening date.'
          : undefined,
    };
  });
  protected readonly editorErrorMatcher: ErrorStateMatcher = {
    isErrorState: (control) => {
      const field = editorFields.find((field) => this.form.controls[field] === control);
      return !!field && !!this.editorErrors()[field];
    },
  };
  protected readonly adjustment = createAdjustmentForm(this.today());
  private readonly adjustmentForm = viewChild<ElementRef<HTMLFormElement>>('adjustmentForm');
  private readonly adjustmentSubmitted = signal(false);
  private readonly adjustmentValue = toSignal(
    this.adjustment.valueChanges.pipe(map(() => this.adjustment.getRawValue())),
    { initialValue: this.adjustment.getRawValue() },
  );
  private readonly adjustmentMinor = computed(() =>
    decimalToMinor(this.adjustmentValue().amount, true, this.i18n.locale()),
  );
  protected readonly adjustmentAmount = computed(() => {
    const minor = this.adjustmentMinor();
    const account = this.selected();
    if (minor === null || !account) return '';
    return `${minor.startsWith('-') ? '' : '+'}${this.format(minor, account.currency)}`;
  });
  protected readonly adjustmentErrors = computed(() => {
    if (!this.adjustmentSubmitted()) return {};
    const minor = this.adjustmentMinor();
    const { date } = this.adjustmentValue();
    return {
      amount:
        minor === null || minor === '0'
          ? 'Enter a nonzero change with at most two decimal places.'
          : undefined,
      date:
        !/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000-')
          ? 'Enter a valid date for the balance change.'
          : undefined,
    };
  });
  protected readonly adjustmentErrorMatcher: ErrorStateMatcher = {
    isErrorState: (control) => {
      const { amount, date } = this.adjustment.controls;
      const errors = this.adjustmentErrors();
      return (control === amount && !!errors.amount) || (control === date && !!errors.date);
    },
  };
  private today(): string {
    const h = this.api.session()?.households.find((h) => h.id === this.api.selectedId());
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: h?.timeZone ?? 'Europe/Belgrade',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date());
    return ['year', 'month', 'day']
      .map((type) => parts.find((p) => p.type === type)!.value)
      .join('-');
  }
  private generation = 0;
  private detailGeneration = 0;
  private detailOpener: { id: string; index: number } | null = null;
  constructor() {
    this.destroyRef.onDestroy(() => this.closeEditor());
    effect((onCleanup) => {
      const id = this.api.selectedId();
      if (id !== this.importHousehold) this.importReview = undefined;
      const generation = ++this.generation;
      onCleanup(() => {
        this.generation++;
        this.detailGeneration++;
      });
      this.busy.set(false);
      untracked(() => this.closeEditor());
      this.rows.set([]);
      this.members.set([]);
      this.detailOpener = null;
      this.selectAccount(null);
      this.movements.set([]);
      this.loading.set(false);
      this.historyLoading.set(false);
      this.loadError.set('');
      this.error.set('');
      this.success.set('');
      this.status.set('all');
      this.resetForm();
      if (id) void this.load(id, generation);
    });
  }
  private current(id: string, g: number): boolean {
    return this.api.selectedId() === id && this.generation === g;
  }
  protected async retry(): Promise<void> {
    const id = this.api.selectedId();
    if (id) await this.load(id, this.generation);
  }
  private async load(id: string, g: number): Promise<void> {
    this.loading.set(true);
    this.loadError.set('');
    try {
      const [rows, members] = await Promise.all([this.service.list(id), this.service.members(id)]);
      if (this.current(id, g)) {
        this.rows.set(rows.accounts);
        this.members.set(members.members);
        if (this.pendingCreate) {
          this.pendingCreate = false;
          await this.router.navigate([], {
            relativeTo: this.route,
            queryParams: { create: null },
            queryParamsHandling: 'merge',
            replaceUrl: true,
          });
          // The shell focuses the page heading after navigation.
          setTimeout(() => {
            if (this.current(id, g)) this.create();
          });
        }
      }
    } catch (e) {
      if (this.current(id, g)) {
        const message = await this.api.handleError(e);
        if (this.current(id, g)) this.loadError.set(message);
      }
    } finally {
      if (this.current(id, g)) this.loading.set(false);
    }
  }
  protected inactiveOwner(id: string | null): boolean {
    return !!id && !this.members().some((m) => m.id === id && m.status === 'active');
  }
  protected owner(id: string | null): string {
    return id
      ? (this.members().find((m) => m.id === id)?.email ?? this.i18n.t('Former member'))
      : this.i18n.t('Household');
  }
  protected setStatus(event: Event): void {
    this.status.set((event.target as HTMLSelectElement).value as 'all' | 'active' | 'archived');
  }
  private selectAccount(row: Account | null): void {
    if (!row || row.id !== this.selected()?.id) {
      this.adjustmentSubmitted.set(false);
      this.adjustment.reset({ amount: '', date: this.today() });
    }
    this.adjustmentReview.set(false);
    this.selected.set(row);
  }
  protected closeDetails(): void {
    const generation = ++this.detailGeneration;
    const opener = this.detailOpener;
    this.detailOpener = null;
    this.selectAccount(null);
    this.historyLoading.set(false);
    afterNextRender(
      () => {
        if (generation !== this.detailGeneration) return;
        const buttons = this.accountButtons();
        const rowIndex = this.filtered().findIndex((row) => row.id === opener?.id);
        const targetIndex =
          rowIndex >= 0 ? rowIndex : Math.min(opener?.index ?? 0, buttons.length - 1);
        const button = buttons[targetIndex]?.nativeElement;
        if (button && !button.disabled) button.focus();
        else (this.statusFilter()?.nativeElement ?? this.heading().nativeElement).focus();
      },
      { injector: this.injector },
    );
  }
  protected async open(row: Account, event?: Event): Promise<void> {
    if (this.busy()) return;
    const id = this.api.selectedId();
    if (!id) return;
    if (event?.currentTarget instanceof HTMLButtonElement) {
      this.detailOpener = {
        id: row.id,
        index: this.filtered().findIndex((item) => item.id === row.id),
      };
    } else if (this.detailOpener?.id !== row.id) {
      this.detailOpener = null;
    }
    const g = this.generation;
    const d = ++this.detailGeneration;
    this.selectAccount(row);
    this.movements.set([]);
    this.cursor.set(null);
    this.historyError.set('');
    this.historyLoading.set(true);
    try {
      const [account, page] = await Promise.all([
        this.service.get(id, row.id),
        this.service.movements(id, row.id),
      ]);
      if (this.current(id, g) && d === this.detailGeneration) {
        this.selected.set(account);
        this.replace(account);
        this.movements.set(page.movements);
        this.cursor.set(page.nextCursor);
      }
    } catch (e) {
      if (this.current(id, g) && d === this.detailGeneration) {
        const m = await this.api.handleError(e);
        if (this.current(id, g) && d === this.detailGeneration) this.historyError.set(m);
      }
    } finally {
      if (this.current(id, g) && d === this.detailGeneration) this.historyLoading.set(false);
    }
  }
  protected async retryHistory(): Promise<void> {
    const row = this.selected();
    if (!row || this.historyLoading()) return;
    // A failed continuation leaves its cursor and the previously loaded rows intact.
    if (this.cursor()) await this.more();
    else {
      this.historyHeading()?.nativeElement.focus({ preventScroll: true });
      await this.open(row);
    }
  }
  protected async more(): Promise<void> {
    const id = this.api.selectedId(),
      row = this.selected(),
      cursor = this.cursor();
    if (!id || !row || !cursor || this.historyLoading()) return;
    // Keep focus on a stable history element before the pagination control disappears.
    this.historyHeading()?.nativeElement.focus({ preventScroll: true });
    const g = this.generation,
      d = this.detailGeneration;
    this.historyLoading.set(true);
    this.historyError.set('');
    try {
      const page = await this.service.movements(id, row.id, cursor);
      if (this.current(id, g) && d === this.detailGeneration) {
        this.movements.update((v) => [...v, ...page.movements]);
        this.cursor.set(page.nextCursor);
      }
    } catch (e) {
      if (this.current(id, g) && d === this.detailGeneration) {
        const m = await this.api.handleError(e);
        if (this.current(id, g) && d === this.detailGeneration) this.historyError.set(m);
      }
    } finally {
      if (this.current(id, g) && d === this.detailGeneration) this.historyLoading.set(false);
    }
  }
  protected create(event?: Event): void {
    if (this.busy() || this.editorRef) return;
    this.error.set('');
    this.resetForm();
    this.openEditor('create', event);
  }

  private openEditor(mode: 'create' | 'edit', event?: Event): void {
    const opener = event?.currentTarget as HTMLButtonElement | null | undefined;
    this.editorMode.set(mode);
    const ref = this.dialogs.open(this.editor(), {
      width: '540px',
      maxWidth: 'calc(100vw - 32px)',
      ariaModal: true,
      autoFocus: 'first-heading',
      restoreFocus: false,
      closeOnNavigation: false,
      closePredicate: () => this.destroyRef.destroyed || !this.busy(),
    });
    this.editorRef = ref;
    ref.afterClosed().subscribe(() => {
      this.editorRef = null;
      if (this.destroyRef.destroyed) return;
      this.editorMode.set(null);
      this.error.set('');
      this.resetForm();
      const addButton = this.addButton()?.nativeElement;
      const fallback =
        addButton?.isConnected && !addButton.disabled ? addButton : this.heading().nativeElement;
      (opener?.isConnected && !opener.disabled ? opener : fallback).focus();
    });
  }

  protected closeEditor(): void {
    if (this.editorRef?.getState() === MatDialogState.OPEN) this.editorRef.close();
  }

  protected beginEdit(row: Account, event: Event): void {
    if (this.busy() || this.historyLoading() || this.editorRef) return;
    if (row.currencyLocked) this.form.controls.currency.disable({ emitEvent: false });
    else this.form.controls.currency.enable({ emitEvent: false });
    this.error.set('');
    this.form.patchValue({
      name: row.name,
      type: row.type,
      currency: row.currency,
      ownerMemberId: row.ownerMemberId ?? '',
      designation: row.designation,
      bankName: row.bankName ?? '',
      cardLastFour: row.cardLastFour ?? '',
    });
    this.openEditor('edit', event);
  }
  protected resetForm(): void {
    this.editorSubmitted.set(false);
    this.conflict.set(null);
    this.form.controls.currency.enable({ emitEvent: false });
    this.form.reset({
      name: '',
      type: 'cash',
      currency: 'RSD',
      ownerMemberId: '',
      designation: 'personal',
      bankName: '',
      cardLastFour: '',
      opening: '0',
      date: this.today(),
    });
  }
  protected async save(): Promise<void> {
    const ref = this.editorRef;
    if (ref?.getState() !== MatDialogState.OPEN || this.busy() || this.conflict()) return;
    this.editorSubmitted.set(true);
    const errors = this.editorErrors();
    const firstInvalid = editorFields.find((field) => errors[field]);
    if (firstInvalid) {
      this.error.set('');
      afterNextRender(
        () => {
          if (this.editorRef !== ref || ref.getState() !== MatDialogState.OPEN) return;
          const field = document
            .getElementById(ref.id)
            ?.querySelector<HTMLElement>(`[formcontrolname="${firstInvalid}"]`);
          field?.focus({ preventScroll: true });
          field?.closest('mat-form-field')?.scrollIntoView?.({ block: 'nearest' });
        },
        { injector: this.injector },
      );
      return;
    }
    const v = this.form.getRawValue();
    const opening = this.openingMinor();
    const row = this.editing() ? this.selected() : null;
    const input: AccountInput = {
      name: v.name.trim(),
      type: v.type,
      currency: row?.currencyLocked ? row.currency : v.currency,
      ownerMemberId: v.ownerMemberId || null,
      designation: v.designation,
      bankName: v.bankName.trim() || null,
      cardLastFour: v.cardLastFour || null,
    };
    this.focusEditor('h2');
    await this.run(
      async (id) =>
        row
          ? this.service.update(id, row.id, { ...input, version: row.version })
          : this.service.create(id, {
              ...input,
              openingBalanceMinor: opening!,
              openingDate: v.date,
            }),
      (saved) => {
        this.replace(saved);
        this.closeEditor();
        this.selectAccount(saved);
        this.success.set(row ? 'Account updated.' : 'Account created.');
        const resume = this.route.snapshot.queryParamMap.get('importDraft');
        if (!row && resume)
          void this.router.navigate(['/transactions/import'], {
            queryParams: { draft: resume },
            info: this.importReview,
          });
        void this.open(saved);
      },
      (e) => {
        if (row && e instanceof ApiError && e.status === 409 && e.code === 'VERSION_CONFLICT') {
          this.conflict.set('reload');
          this.focusEditor('[data-conflict-heading]');
          return true;
        }
        this.focusEditor('h2');
        return false;
      },
    );
  }

  private focusEditor(selector: string): void {
    const ref = this.editorRef;
    if (!ref) return;
    afterNextRender(
      () => {
        if (this.editorRef === ref && ref.getState() === MatDialogState.OPEN) {
          document.getElementById(ref.id)?.querySelector<HTMLElement>(selector)?.focus();
        }
      },
      { injector: this.injector },
    );
  }

  protected async reloadConflict(): Promise<void> {
    const id = this.api.selectedId();
    const row = this.selected();
    const ref = this.editorRef;
    if (!id || !row || !ref || !this.conflict() || this.busy()) return;
    const g = this.generation;
    this.focusEditor('[data-conflict-heading]');
    this.busy.set(true);
    this.error.set('');
    this.conflict.set('reload');
    try {
      const [latest, members] = await Promise.all([
        this.service.get(id, row.id),
        this.service.members(id),
      ]);
      if (this.current(id, g) && this.editorRef === ref) {
        this.members.set(members.members);
        this.conflict.set(latest);
      }
    } catch (e) {
      if (this.current(id, g) && this.editorRef === ref) {
        const message = await this.api.handleError(e);
        if (this.current(id, g) && this.editorRef === ref) this.error.set(message);
      }
    } finally {
      if (this.current(id, g) && this.editorRef === ref) {
        this.busy.set(false);
        this.focusEditor('[data-conflict-heading]');
      }
    }
  }

  protected acceptConflict(): void {
    const latest = this.conflict();
    if (!latest || latest === 'reload' || latest.status !== 'active' || this.busy()) return;
    this.selected.set(latest);
    this.replace(latest);
    if (latest.currencyLocked) {
      this.form.controls.currency.setValue(latest.currency);
      this.form.controls.currency.disable();
    } else {
      this.form.controls.currency.enable();
    }
    this.conflict.set(null);
    this.error.set('');
    this.focusEditor('[formcontrolname="name"]');
  }

  protected async toggle(row: Account): Promise<void> {
    if (this.historyLoading()) return;
    await this.run(
      (id) => this.service.toggle(id, row),
      (saved) => {
        this.replace(saved);
        this.selected.set(saved);
        this.success.set(
          saved.status === 'active'
            ? 'Account restored.'
            : 'Account archived. Its history and balances are preserved.',
        );
      },
    );
  }
  protected async adjust(row: Account): Promise<void> {
    if (this.historyLoading() || this.busy()) return;
    this.adjustmentSubmitted.set(true);
    const errors = this.adjustmentErrors();
    const firstInvalid = errors.amount ? 'amount' : errors.date ? 'date' : null;
    if (firstInvalid) {
      this.adjustmentReview.set(false);
      afterNextRender(
        () => {
          if (this.selected()?.id !== row.id || !this.adjustmentErrors()[firstInvalid]) return;
          const field = this.adjustmentForm()?.nativeElement.querySelector<HTMLInputElement>(
            `[formcontrolname="${firstInvalid}"]`,
          );
          field?.focus({ preventScroll: true });
          field?.closest('mat-form-field')?.scrollIntoView?.({ block: 'nearest' });
        },
        { injector: this.injector },
      );
      return;
    }
    if (!this.adjustmentReview()) {
      this.adjustmentReview.set(true);
      return;
    }
    const { date } = this.adjustmentValue();
    const minor = this.adjustmentMinor()!;
    await this.run(
      (id) => this.service.adjust(id, row, minor, date),
      (saved) => {
        this.replace(saved);
        this.selected.set(saved);
        this.adjustmentSubmitted.set(false);
        this.adjustment.controls.amount.reset();
        this.adjustmentReview.set(false);
        this.success.set('Balance change recorded.');
        void this.open(saved);
        const householdId = this.api.selectedId()!;
        const generation = this.generation;
        const detailGeneration = this.detailGeneration;
        afterNextRender(
          () => {
            if (
              !this.current(householdId, generation) ||
              this.detailGeneration !== detailGeneration ||
              this.selected()?.id !== saved.id
            ) {
              return;
            }
            this.adjustmentForm()
              ?.nativeElement.querySelector<HTMLInputElement>('[formcontrolname="amount"]')
              ?.focus();
          },
          { injector: this.injector },
        );
      },
    );
  }
  private replace(saved: Account): void {
    this.rows.update((rows) =>
      rows.some((a) => a.id === saved.id)
        ? rows.map((a) => (a.id === saved.id ? saved : a))
        : [...rows, saved],
    );
  }
  private async run(
    action: (id: string) => Promise<Account>,
    apply: (a: Account) => void,
    onError?: (error: unknown) => boolean,
  ): Promise<void> {
    const id = this.api.selectedId();
    if (!id || this.busy()) return;
    const g = this.generation;
    this.busy.set(true);
    this.error.set('');
    this.success.set('');
    try {
      const saved = await action(id);
      if (this.current(id, g)) {
        this.busy.set(false);
        apply(saved);
        void this.workspace.load(id);
      }
    } catch (e) {
      if (this.current(id, g) && !onError?.(e)) {
        const m = await this.api.handleError(e);
        if (this.current(id, g)) this.error.set(m);
      }
    } finally {
      if (this.current(id, g)) this.busy.set(false);
    }
  }
}
