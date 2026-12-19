import { Localization } from '../../../core/i18n/localization';
import {
  afterNextRender,
  AfterViewInit,
  Component,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  input,
  output,
  Renderer2,
  Signal,
  signal,
  viewChild,
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { MatButton } from '@angular/material/button';
import { ErrorStateMatcher } from '@angular/material/core';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { Api, ApiError } from '../../../core/api';
import { ActionFocus, captureActionFocus } from '../../../shared/ui/action-focus';

@Component({
  selector: 'app-auth-panel',
  imports: [MatButton, MatFormFieldModule, MatInput, ReactiveFormsModule],
  templateUrl: './auth-panel.html',
  styleUrl: './auth-panel.css',
})
export class AuthPanel implements AfterViewInit {
  protected readonly i18n = inject(Localization);
  private readonly api = inject(Api);
  private readonly document = inject(DOCUMENT);
  private readonly renderer = inject(Renderer2);
  private readonly injector = inject(Injector);
  private readonly emailField = viewChild<ElementRef<HTMLInputElement>>('emailField');
  private readonly passwordField = viewChild('passwordField', { read: MatInput });
  private readonly confirmationField = viewChild<ElementRef<HTMLInputElement>>('confirmationField');
  private readonly codeField = viewChild<ElementRef<HTMLInputElement>>('codeField');
  private readonly submitError = viewChild<ElementRef<HTMLElement>>('submitError');
  private pendingFocus: ActionFocus | null = null;
  readonly ready = output<void>();
  readonly authenticated = output<ActionFocus>();
  readonly invite = input('');
  protected readonly sessionNotice = this.api.sessionNotice;
  protected readonly authMode = signal<'login' | 'register' | 'recover' | null>(null);
  protected readonly authPending = signal(false);
  protected readonly codePending = signal(false);
  protected readonly codeSent = signal(false);
  protected readonly verificationRequired = signal(false);
  protected readonly authError = signal('');
  protected readonly confirmation = new FormControl('', { nonNullable: true });
  protected readonly passwordMismatch = signal(false);
  protected readonly confirmationErrorMatcher: ErrorStateMatcher = {
    isErrorState: () => this.passwordMismatch(),
  };
  constructor() {
    inject(DestroyRef).onDestroy(() => this.pendingFocus?.release());
  }

  ngAfterViewInit(): void {
    this.ready.emit();
  }

  protected chooseAuth(mode: 'login' | 'register' | 'recover'): void {
    const password = this.passwordField();
    if (password) password.value = '';
    this.authMode.set(mode);
    this.verificationRequired.set(false);
    this.codeSent.set(false);
    this.authError.set('');
    this.passwordMismatch.set(false);
    this.confirmation.reset();
    this.focusTarget(this.emailField);
  }
  protected checkPasswordMatch(): void {
    if (
      this.passwordMismatch() &&
      this.passwordField()?.value === this.confirmationField()?.nativeElement.value
    ) {
      this.passwordMismatch.set(false);
    }
  }
  protected emailChanged(): void {
    this.codeSent.set(false);
    const code = this.codeField()?.nativeElement;
    if (code) code.value = '';
    this.verificationRequired.set(false);
    this.authError.set('');
  }
  protected async requestCode(): Promise<void> {
    const email = this.emailField()?.nativeElement;
    if (!email || !email.reportValidity() || this.codePending()) return;
    this.codePending.set(true);
    this.authError.set('');
    try {
      await this.api.request('/auth/request-code', 'POST', { email: email.value.trim() });
      this.codeSent.set(true);
      const code = this.codeField()?.nativeElement;
      if (code) code.value = '';
    } catch (e) {
      this.authError.set(await this.api.handleError(e));
    } finally {
      this.codePending.set(false);
    }
  }
  protected async authenticate(event: Event): Promise<void> {
    event.preventDefault();
    if (this.authPending() || this.codePending()) return;
    const form = event.target as HTMLFormElement;
    const data = new FormData(form);
    const email = String(data.get('email') ?? '').trim();
    const password = String(data.get('password') ?? '');
    const mode = this.authMode();
    if (!mode) return;
    this.pendingFocus?.release();
    const focus = captureActionFocus(this.document, this.renderer, form);
    this.pendingFocus = focus;
    this.authError.set('');
    const mismatch = mode !== 'login' && password !== String(data.get('confirmation') ?? '');
    this.passwordMismatch.set(mismatch);
    if (mismatch) {
      this.focusTarget(this.confirmationField, focus);
      return;
    }
    this.authPending.set(true);
    try {
      const code = String(data.get('code') ?? '');
      await this.api.request(
        `/auth/${mode}`,
        'POST',
        mode !== 'login' || this.verificationRequired()
          ? { email, password, code }
          : { email, password },
      );
      form.reset();
      this.confirmation.reset();
      await this.api.refreshSession();
      this.authMode.set(null);
      this.pendingFocus = null;
      if (focus?.retained) this.authenticated.emit(focus);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'EMAIL_VERIFICATION_REQUIRED' && mode === 'login') {
        this.verificationRequired.set(true);
        this.focusTarget(this.codeField, focus);
        return;
      }
      const message =
        e instanceof ApiError &&
        e.code === 'INVALID_CREDENTIALS' &&
        (mode !== 'login' || this.verificationRequired())
          ? 'Invalid email, password, or code. Please try again.'
          : await this.api.handleError(e);
      const error = message === this.sessionNotice() ? '' : message;
      this.authError.set(error);
      const invalidCredentials = e instanceof ApiError && e.code === 'INVALID_CREDENTIALS';
      this.focusTarget(invalidCredentials || !error ? this.emailField : this.submitError, focus);
    } finally {
      this.authPending.set(false);
    }
  }
  private focusTarget(
    target: Signal<ElementRef<HTMLElement> | undefined>,
    focus?: ActionFocus | null,
  ): void {
    if (focus === null) return;
    afterNextRender(
      () => {
        const retained = !focus || focus.retained;
        focus?.release();
        if (this.pendingFocus === focus) this.pendingFocus = null;
        if (retained) target()?.nativeElement.focus();
      },
      { injector: this.injector },
    );
  }
}
