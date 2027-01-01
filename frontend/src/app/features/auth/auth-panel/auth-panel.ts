import { Localization } from '../../../core/i18n/localization';
import {
  afterNextRender,
  AfterViewInit,
  Component,
  computed,
  effect,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  input,
  output,
  Renderer2,
  Signal,
  signal,
  untracked,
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
  private readonly submitError = viewChild<ElementRef<HTMLElement>>('submitError');
  private readonly passwordPrompt = viewChild<ElementRef<HTMLElement>>('passwordPrompt');
  private pendingFocus: ActionFocus | null = null;
  readonly ready = output<void>();
  readonly authenticated = output<ActionFocus>();
  readonly invite = input('');
  readonly authLink = input<{ purpose: 'register' | 'verify' | 'recover'; token: string } | null>(
    null,
  );
  readonly linkDone = output<void>();
  protected readonly sessionNotice = this.api.sessionNotice;
  protected readonly authMode = signal<'login' | 'register' | 'recover' | null>(null);
  protected readonly authPending = signal(false);
  protected readonly emailSent = signal(false);
  protected readonly passwordRequired = signal(false);
  protected readonly recovered = signal(false);
  protected readonly needsNewPassword = computed(
    () =>
      this.authLink()?.purpose === 'recover' ||
      (!this.authLink() && this.authMode() === 'register'),
  );
  protected readonly needsPassword = computed(
    () =>
      this.needsNewPassword() ||
      this.passwordRequired() ||
      (!this.authLink() && this.authMode() === 'login'),
  );
  protected readonly heading = computed(() => {
    if (this.authLink())
      return this.authLink()?.purpose === 'recover' ? 'Reset password' : 'Confirm email';
    if (this.authMode() === 'register') return 'Create account';
    return this.authMode() === 'recover' ? 'Reset password' : 'Sign in';
  });
  protected readonly submitLabel = computed(() => {
    if (this.authPending()) return 'Please wait…';
    if (!this.authLink() && this.authMode() === 'recover') return 'Send recovery link';
    return this.heading();
  });
  protected readonly authError = signal('');
  protected readonly confirmation = new FormControl('', { nonNullable: true });
  protected readonly passwordMismatch = signal(false);
  protected readonly confirmationErrorMatcher: ErrorStateMatcher = {
    isErrorState: () => this.passwordMismatch(),
  };
  constructor() {
    effect(() => {
      const link = this.authLink();
      untracked(() => {
        this.passwordRequired.set(false);
        this.passwordMismatch.set(false);
        this.emailSent.set(false);
        if (link) this.recovered.set(false);
        const password = this.passwordField();
        if (password) password.value = '';
        this.confirmation.reset();
        this.authError.set(
          link && !link.token
            ? 'This link is invalid or expired. Please start again to receive a new link.'
            : '',
        );
      });
    });
    inject(DestroyRef).onDestroy(() => this.pendingFocus?.release());
  }

  ngAfterViewInit(): void {
    this.ready.emit();
  }

  protected chooseAuth(mode: 'login' | 'register' | 'recover'): void {
    const password = this.passwordField();
    if (password) password.value = '';
    this.authMode.set(mode);
    this.emailSent.set(false);
    this.passwordRequired.set(false);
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
  protected async authenticate(event: Event): Promise<void> {
    event.preventDefault();
    if (this.authPending() || (this.authLink() && !this.authLink()?.token)) return;
    const form = event.target as HTMLFormElement;
    const data = new FormData(form);
    const link = this.authLink();
    const mode = this.authMode();
    const password = String(data.get('password') ?? '');
    const mismatch =
      ((mode === 'register' && !link) || link?.purpose === 'recover') &&
      password !== String(data.get('confirmation') ?? '');
    this.passwordMismatch.set(mismatch);
    if (mismatch) {
      this.focusTarget(this.confirmationField);
      return;
    }
    this.pendingFocus?.release();
    const focus = captureActionFocus(this.document, this.renderer, form);
    this.pendingFocus = focus;
    this.authError.set('');
    this.authPending.set(true);
    try {
      if (link) {
        if (link.purpose === 'recover') {
          await this.api.request('/auth/recover', 'POST', { token: link.token, password });
          this.api.session.set(null);
          this.api.selectedId.set(null);
          this.linkDone.emit();
          this.recovered.set(true);
          this.authMode.set('login');
        } else {
          await this.api.request('/auth/confirm', 'POST', {
            purpose: link.purpose,
            token: link.token,
            ...(this.passwordRequired() ? { password } : {}),
          });
          await this.api.refreshSession();
          this.linkDone.emit();
          this.pendingFocus = null;
          if (focus?.retained) this.authenticated.emit(focus);
        }
      } else if (mode) {
        const email = String(data.get('email') ?? '').trim();
        const result = await this.api.request<{ pending?: boolean }>(
          mode === 'recover' ? '/auth/request-recovery' : `/auth/${mode}`,
          'POST',
          mode === 'recover' ? { email } : { email, password },
        );
        if (mode !== 'login' || result?.pending) {
          this.emailSent.set(true);
        } else {
          await this.api.refreshSession();
          this.authMode.set(null);
          this.pendingFocus = null;
          if (focus?.retained) this.authenticated.emit(focus);
        }
      }
      const passwordInput = form.querySelector<HTMLInputElement>('#auth-password');
      if (passwordInput) passwordInput.value = '';
      this.confirmation.reset();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'PASSWORD_REQUIRED' && link) {
        this.passwordRequired.set(true);
        this.focusTarget(this.passwordPrompt, focus);
        return;
      }
      const message =
        e instanceof ApiError && e.code === 'INVALID_LINK'
          ? 'This link is invalid or expired. Please start again to receive a new link.'
          : e instanceof ApiError && e.code === 'INVALID_CREDENTIALS'
            ? 'Invalid email or password.'
            : await this.api.handleError(e);
      this.authError.set(message);
      this.focusTarget(
        e instanceof ApiError && e.code === 'INVALID_CREDENTIALS' && !link
          ? this.emailField
          : this.submitError,
        focus,
      );
    } finally {
      this.authPending.set(false);
    }
  }
  protected startOver(): void {
    this.linkDone.emit();
    this.passwordRequired.set(false);
    this.chooseAuth('login');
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
