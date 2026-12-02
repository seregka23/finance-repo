import {
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  signal,
  TemplateRef,
  untracked,
  viewChild,
} from '@angular/core';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { MatButton } from '@angular/material/button';
import { MatDialog, MatDialogModule, MatDialogRef, MatDialogState } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { RouterLink } from '@angular/router';
import { Api } from '../../core/api';
import { Localization } from '../../core/i18n/localization';
import { Workspace } from '../../core/workspace';
import { Account } from '../accounts/account.model';
import { AccountsService } from '../accounts/accounts.service';
import { Reserve, ReserveMovement, ReservesService } from './reserves.service';
import { decimalToMinor, formatMinor } from '../../shared/formatters/formatters';

const editorTitles = {
  create: 'Create reserve',
  edit: 'Edit reserve',
  delete: 'Delete reserve?',
  allocation: 'Allocate funds',
  release: 'Release funds',
} as const;
type EditorMode = keyof typeof editorTitles;

@Component({
  imports: [
    ReactiveFormsModule,
    RouterLink,
    MatButton,
    MatDialogModule,
    MatFormFieldModule,
    MatInput,
  ],
  templateUrl: './reserves.html',
  styleUrl: './reserves.css',
})
export class Reserves {
  protected api = inject(Api);
  protected i18n = inject(Localization);
  private service = inject(ReservesService);
  private accountsService = inject(AccountsService);
  private workspace = inject(Workspace);
  private fb = inject(FormBuilder);
  private readonly dialogs = inject(MatDialog);
  private readonly destroyRef = inject(DestroyRef);
  private readonly editor = viewChild.required<TemplateRef<unknown>>('editor');
  private readonly heading = viewChild.required<ElementRef<HTMLElement>>('heading');
  private readonly detailHeading = viewChild<ElementRef<HTMLElement>>('detailHeading');
  private editorRef: MatDialogRef<unknown> | null = null;
  private rows = signal<Reserve[]>([]);
  protected showArchived = signal(false);
  protected visibleRows = computed(() =>
    this.rows().filter((row) => row.status === (this.showArchived() ? 'archived' : 'active')),
  );
  protected accounts = signal<Account[]>([]);
  protected active = computed(() => this.accounts().filter((a) => a.status === 'active'));
  protected selected = signal<Reserve | null>(null);
  protected editorAccounts = computed(() => {
    const currentId = this.mode() === 'edit' ? this.selected()?.accountId : undefined;
    const current = currentId ? this.account(currentId) : undefined;
    return current?.status === 'archived' ? [...this.active(), current] : this.active();
  });
  protected movements = signal<ReserveMovement[]>([]);
  protected cursor = signal<string | null>(null);
  protected loading = signal(false);
  protected historyLoading = signal(false);
  protected busy = signal(false);
  protected loadError = signal('');
  protected historyError = signal('');
  protected error = signal('');
  protected success = signal('');
  protected mode = signal<EditorMode | null>(null);
  protected editorTitle = computed(() => {
    const mode = this.mode();
    return mode ? editorTitles[mode] : '';
  });
  protected form = this.fb.nonNullable.group({ name: '', accountId: '', amount: '' });
  private generation = 0;
  private detailGeneration = 0;
  constructor() {
    this.destroyRef.onDestroy(() => this.close());
    effect((onCleanup) => {
      const id = this.api.selectedId(),
        g = ++this.generation;
      onCleanup(() => {
        this.generation++;
        this.detailGeneration++;
      });
      this.busy.set(false);
      untracked(() => this.close());
      this.rows.set([]);
      this.showArchived.set(false);
      this.accounts.set([]);
      this.selected.set(null);
      this.movements.set([]);
      this.cursor.set(null);
      this.error.set('');
      this.success.set('');
      this.loadError.set('');
      this.historyError.set('');
      this.loading.set(false);
      this.historyLoading.set(false);
      if (id) void this.load(id, g);
    });
  }
  private current(id: string, g: number) {
    return this.api.selectedId() === id && this.generation === g;
  }
  private baseError(e: unknown, target: { set(v: string): void }, id: string, g: number) {
    void this.api.handleError(e).then((m) => {
      if (this.current(id, g)) target.set(m);
    });
  }
  protected retry() {
    const id = this.api.selectedId();
    if (id) void this.load(id, this.generation);
  }
  private async load(id: string, g: number) {
    this.loading.set(true);
    this.loadError.set('');
    try {
      const [r, a] = await Promise.all([this.service.list(id), this.accountsService.list(id)]);
      if (this.current(id, g)) {
        this.rows.set(r.reserves);
        this.accounts.set(a.accounts);
      }
    } catch (e) {
      this.baseError(e, this.loadError, id, g);
    } finally {
      if (this.current(id, g)) this.loading.set(false);
    }
  }
  protected account(id: string) {
    return this.accounts().find((a) => a.id === id);
  }
  protected money(v: string, c: string) {
    return formatMinor(v, c, this.i18n.locale());
  }
  protected closeDetail() {
    this.detailGeneration++;
    this.selected.set(null);
    this.historyLoading.set(false);
  }
  protected toggleArchive() {
    this.closeDetail();
    this.showArchived.update((current) => !current);
  }
  protected async open(row: Reserve, focusDetail = true) {
    const id = this.api.selectedId();
    if (!id || this.busy()) return;
    const g = this.generation,
      d = ++this.detailGeneration;
    this.selected.set(row);
    this.movements.set([]);
    this.cursor.set(null);
    this.historyError.set('');
    this.historyLoading.set(true);
    if (focusDetail)
      requestAnimationFrame(() => {
        if (this.current(id, g) && d === this.detailGeneration) {
          this.detailHeading()?.nativeElement.focus();
        }
      });
    try {
      const [r, p] = await Promise.all([
        this.service.get(id, row.id),
        this.service.movements(id, row.id),
      ]);
      if (this.current(id, g) && d === this.detailGeneration) {
        this.selected.set(r);
        this.movements.set(p.movements);
        this.cursor.set(p.nextCursor);
      }
    } catch (e) {
      if (d === this.detailGeneration) this.baseError(e, this.historyError, id, g);
    } finally {
      if (this.current(id, g) && d === this.detailGeneration) this.historyLoading.set(false);
    }
  }
  protected async more() {
    const id = this.api.selectedId(),
      row = this.selected(),
      cursor = this.cursor();
    if (!id || !row || !cursor || this.historyLoading()) return;
    const g = this.generation,
      d = this.detailGeneration;
    this.historyLoading.set(true);
    this.historyError.set('');
    try {
      const p = await this.service.movements(id, row.id, cursor);
      if (this.current(id, g) && d === this.detailGeneration) {
        this.movements.update((m) => [...m, ...p.movements]);
        this.cursor.set(p.nextCursor);
      }
    } catch (e) {
      if (d === this.detailGeneration) this.baseError(e, this.historyError, id, g);
    } finally {
      if (this.current(id, g) && d === this.detailGeneration) this.historyLoading.set(false);
    }
  }
  protected start(mode: EditorMode, event: Event) {
    if (this.busy() || this.editorRef || (mode === 'create' && !this.active().length)) return;
    const row = this.selected();
    if (mode !== 'create' && row?.status !== 'active') return;
    const opener = event.currentTarget as HTMLButtonElement;
    this.error.set('');
    this.form.reset({
      name: mode === 'edit' ? (row?.name ?? '') : '',
      accountId: {
        value: mode === 'edit' ? (row?.accountId ?? '') : (this.active()[0]?.id ?? ''),
        disabled: mode === 'edit' && row?.balanceMinor !== '0',
      },
      amount: '',
    });
    this.mode.set(mode);
    const ref = this.dialogs.open(this.editor(), {
      width: '420px',
      maxWidth: 'calc(100vw - 32px)',
      ariaModal: true,
      role: mode === 'delete' ? 'alertdialog' : 'dialog',
      ariaDescribedBy: mode === 'delete' ? 'reserve-delete-description' : null,
      autoFocus: 'first-heading',
      delayFocusTrap: false,
      restoreFocus: false,
      closeOnNavigation: false,
      closePredicate: () => this.destroyRef.destroyed || !this.busy(),
    });
    this.editorRef = ref;
    ref.afterClosed().subscribe(() => {
      this.editorRef = null;
      if (this.destroyRef.destroyed) return;
      this.mode.set(null);
      this.error.set('');
      if (mode === 'delete' && !this.selected()) {
        this.heading().nativeElement.focus();
      } else {
        const fallback = this.detailHeading()?.nativeElement ?? this.heading().nativeElement;
        (opener.isConnected && !opener.disabled ? opener : fallback).focus();
      }
    });
  }
  protected close() {
    if (this.editorRef?.getState() === MatDialogState.OPEN) this.editorRef.close();
  }
  protected async save() {
    const id = this.api.selectedId(),
      mode = this.mode(),
      row = this.selected();
    if (!id || !mode || this.busy() || this.editorRef?.getState() !== MatDialogState.OPEN) return;
    const value = this.form.getRawValue();
    const name = value.name.trim();
    const activeAccount = this.active().some((account) => account.id === value.accountId);
    let request: () => Promise<Reserve>;
    if (mode === 'create') {
      if (!name || name.length > 100 || !activeAccount) {
        this.error.set('Enter a name and choose an active account.');
        return;
      }
      request = () => this.service.create(id, value.accountId, name);
    } else {
      if (!row || row.status !== 'active') return;
      if (mode === 'edit') {
        if (!name || name.length > 100) {
          this.error.set('Enter a reserve name of up to 100 characters.');
          return;
        }
        const changeAccount = value.accountId !== row.accountId;
        if (changeAccount && row.balanceMinor !== '0') {
          this.error.set('Release all reserved funds before changing the account.');
          return;
        }
        if (changeAccount && !activeAccount) {
          this.error.set('This account is unavailable or cannot be used for this operation.');
          return;
        }
        if (!changeAccount && name === row.name) {
          this.close();
          return;
        }
        request = () =>
          this.service.update(id, row.id, {
            ...(name !== row.name ? { name } : {}),
            ...(changeAccount ? { accountId: value.accountId } : {}),
          });
      } else if (mode === 'delete') {
        request = () => this.service.remove(id, row.id);
      } else {
        const minor = decimalToMinor(value.amount, false, this.i18n.locale());
        if (!minor || BigInt(minor) <= 0n || BigInt(minor) > BigInt(Number.MAX_SAFE_INTEGER)) {
          this.error.set('Enter a valid amount.');
          return;
        }
        request = async () => (await this.service.move(id, row.id, mode, minor)).reserve;
      }
    }
    const g = this.generation;
    this.busy.set(true);
    this.error.set('');
    try {
      const saved = await request();
      if (!this.current(id, g)) return;
      this.rows.update((rows) => [
        ...rows
          .filter((reserve) => reserve.id !== saved.id)
          .map((reserve) =>
            reserve.id === row?.id ? { ...reserve, status: 'archived' as const } : reserve,
          ),
        saved,
      ]);
      this.busy.set(false);
      if (mode === 'delete') this.closeDetail();
      else {
        this.showArchived.set(false);
        void this.open(saved, false);
      }
      this.close();
      this.success.set(
        mode === 'create'
          ? 'Reserve created.'
          : mode === 'delete'
            ? 'Reserve deleted.'
            : 'Reserve updated.',
      );
      void this.workspace.load(id);
      void this.load(id, g);
    } catch (e) {
      if (this.current(id, g)) {
        const message = await this.api.handleError(e);
        if (this.current(id, g)) this.error.set(message);
      }
    } finally {
      if (this.current(id, g)) this.busy.set(false);
    }
  }
}
