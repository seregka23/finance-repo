import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  signal,
  TemplateRef,
  untracked,
  viewChild,
} from '@angular/core';
import {
  form,
  FormField,
  FormRoot,
  maxLength,
  readonly,
  required,
  validate,
} from '@angular/forms/signals';
import { MatButton } from '@angular/material/button';
import { MatDialog, MatDialogModule, MatDialogRef, MatDialogState } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { Api } from '../../../core/api';
import { Localization } from '../../../core/i18n/localization';
import { decimalToMinor, formatMinor } from '../../../shared/formatters/formatters';

interface PlannedExpense {
  id: string;
  month: string;
  title: string;
  amountMinor: string;
}

interface PlannedExpensesSummary {
  month: string;
  items: PlannedExpense[];
  totalMinor: string;
  availableMinor: string | null;
  remainingMinor: string | null;
}

interface Scope {
  householdId: string;
  month: string;
}
type Editor = { mode: 'add' } | { mode: 'edit' | 'delete'; row: PlannedExpense };

@Component({
  selector: 'app-planned-expenses',
  imports: [FormField, FormRoot, MatButton, MatDialogModule, MatFormFieldModule, MatInput],
  templateUrl: './planned-expenses.html',
  styleUrl: './planned-expenses.css',
})
export class PlannedExpenses {
  readonly householdId = input.required<string>();
  readonly month = input.required<string>();
  protected readonly i18n = inject(Localization);
  private readonly api = inject(Api);
  private readonly dialogs = inject(MatDialog);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly heading = viewChild.required<ElementRef<HTMLElement>>('heading');
  private readonly editor = viewChild.required<TemplateRef<unknown>>('editor');
  private readonly confirmation = viewChild.required<TemplateRef<unknown>>('confirmation');
  private readonly scope = computed<Scope>(() => ({
    householdId: this.householdId(),
    month: this.month(),
  }));
  private dialogRef: MatDialogRef<unknown> | null = null;
  private dialogScope: Scope | null = null;
  private loadSequence = 0;
  protected readonly summary = signal<PlannedExpensesSummary | null>(null);
  protected readonly loading = signal(false);
  protected readonly loadError = signal('');
  protected readonly error = signal('');
  protected readonly success = signal('');
  protected readonly busy = signal(false);
  protected readonly activeEditor = signal<Editor | null>(null);
  protected readonly shortfall = computed(
    () => this.summary()?.remainingMinor?.startsWith('-') ?? false,
  );
  private readonly draft = signal({ title: '', amount: '' });
  protected readonly expenseForm = form(
    this.draft,
    (path) => {
      required(path.title);
      maxLength(path.title, 200);
      validate(path.title, ({ value }) =>
        value().trim() && !value().includes('\0') ? undefined : { kind: 'invalidTitle' },
      );
      required(path.amount);
      validate(path.amount, ({ value }) =>
        this.amountMinor(value()) ? undefined : { kind: 'invalidAmount' },
      );
      readonly(path.title, { when: () => this.busy() });
      readonly(path.amount, { when: () => this.busy() });
    },
    {
      submission: {
        action: () => this.save(),
        onInvalid: () => {
          const field = this.expenseForm.title().invalid()
            ? this.expenseForm.title()
            : this.expenseForm.amount();
          afterNextRender(() => field.focusBoundControl(), { injector: this.injector });
        },
      },
    },
  );

  constructor() {
    this.destroyRef.onDestroy(() => this.dialogRef?.close());
    effect(() => {
      const scope = this.scope();
      untracked(() => {
        this.busy.set(false);
        this.dialogRef?.close();
        this.activeEditor.set(null);
        this.error.set('');
        this.success.set('');
        this.summary.set(null);
        void this.load(scope);
      });
    });
  }

  protected money(value: string): string {
    return formatMinor(value, 'RSD', this.i18n.locale());
  }
  protected retry(): void {
    void this.load(this.scope());
  }

  protected open(event: Event, edit: Editor): void {
    if (this.dialogRef || this.busy() || this.loading() || this.loadError() || !this.summary())
      return;
    const row = edit.mode === 'add' ? undefined : edit.row;
    const opener = event.currentTarget as HTMLButtonElement;
    const scope = this.scope();
    this.error.set('');
    this.activeEditor.set(edit);
    const digits = row?.amountMinor.padStart(3, '0') ?? '';
    const separator = this.i18n.language() === 'en' ? '.' : ',';
    this.expenseForm().reset({
      title: row?.title ?? '',
      amount: digits ? digits.slice(0, -2) + separator + digits.slice(-2) : '',
    });

    const removing = edit.mode === 'delete';
    const ref = this.dialogs.open(removing ? this.confirmation() : this.editor(), {
      role: removing ? 'alertdialog' : 'dialog',
      autoFocus: removing ? 'first-tabbable' : '#planned-expense-name',
      width: '420px',
      maxWidth: 'calc(100vw - 32px)',
      maxHeight: '100dvh',
      ariaModal: true,
      restoreFocus: false,
      closePredicate: () => !this.current(scope) || !this.busy(),
    });
    this.dialogRef = ref;
    this.dialogScope = scope;
    ref.afterClosed().subscribe(() => {
      this.dialogRef = null;
      this.dialogScope = null;
      if (!this.current(scope)) return;
      this.activeEditor.set(null);
      const removed = removing && this.success() === 'Planned expense deleted.';
      const focus =
        !removed && opener.isConnected && !opener.disabled ? opener : this.heading().nativeElement;
      focus.focus();
    });
  }

  protected close(): void {
    this.dialogRef?.close();
  }

  protected async remove(): Promise<void> {
    const edit = this.activeEditor();
    if (edit?.mode === 'delete') {
      await this.mutate('DELETE', edit.row.id, undefined, 'Planned expense deleted.');
    }
  }

  private async save(): Promise<void> {
    const edit = this.activeEditor();
    const { title, amount } = this.draft();
    const amountMinor = this.amountMinor(amount);
    if (!edit || edit.mode === 'delete' || !amountMinor) return;
    const body = { title: title.trim(), amountMinor };
    if (edit.mode === 'add') {
      await this.mutate(
        'POST',
        undefined,
        { ...body, month: this.month() },
        'Planned expense added.',
      );
    } else {
      await this.mutate('PATCH', edit.row.id, body, 'Planned expense updated.');
    }
  }

  private amountMinor(value: string): string | null {
    const result = decimalToMinor(value, false, this.i18n.locale());
    return result && result !== '0' && BigInt(result) <= BigInt(Number.MAX_SAFE_INTEGER)
      ? result
      : null;
  }

  private base(scope: Scope): string {
    return `/households/${encodeURIComponent(scope.householdId)}/planned-expenses`;
  }

  private current(scope: Scope): boolean {
    return !this.destroyRef.destroyed && this.scope() === scope;
  }

  private async load(scope: Scope): Promise<void> {
    const sequence = ++this.loadSequence;
    const current = () => this.current(scope) && this.loadSequence === sequence;
    this.loading.set(true);
    this.loadError.set('');
    try {
      const summary = await this.api.request<PlannedExpensesSummary>(
        `${this.base(scope)}?month=${encodeURIComponent(scope.month)}`,
      );
      if (current()) this.summary.set(summary);
    } catch (error) {
      if (!current()) return;
      const message = await this.api.handleError(error);
      if (current()) this.loadError.set(message);
    } finally {
      if (current()) this.loading.set(false);
    }
  }

  private async mutate(
    method: 'POST' | 'PATCH' | 'DELETE',
    id: string | undefined,
    body: { title: string; amountMinor: string; month?: string } | undefined,
    success: string,
  ): Promise<void> {
    const scope = this.dialogScope;
    if (
      !scope ||
      !this.current(scope) ||
      this.busy() ||
      this.dialogRef?.getState() !== MatDialogState.OPEN
    )
      return;
    this.busy.set(true);
    this.error.set('');
    this.success.set('');
    try {
      const path = this.base(scope) + (id ? '/' + encodeURIComponent(id) : '');
      if (body) {
        await this.api.request(path, method, body);
      } else {
        await this.api.request(path, method);
      }
      if (!this.current(scope)) return;
      this.busy.set(false);
      this.close();
      this.success.set(success);
      this.summary.set(null);
      await this.load(scope);
    } catch (error) {
      if (!this.current(scope)) return;
      const message = await this.api.handleError(error);
      if (this.current(scope)) this.error.set(message);
    } finally {
      if (this.current(scope)) this.busy.set(false);
    }
  }
}
