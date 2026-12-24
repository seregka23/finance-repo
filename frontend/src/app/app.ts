import { Localization } from './core/i18n/localization';
import {
  afterNextRender,
  Component,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  Renderer2,
  signal,
  viewChild,
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import {
  NavigationEnd,
  NavigationStart,
  Router,
  RouterOutlet,
  RouterLink,
  RouterLinkActive,
} from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatButton } from '@angular/material/button';
import { MatRipple } from '@angular/material/core';
import { Api, ApiError, AuthConfig } from './core/api';
import { Feedback } from './features/feedback/feedback';
import { AuthPanel } from './features/auth/auth-panel/auth-panel';
import { ActionFocus, captureActionFocus } from './shared/ui/action-focus';
const INVITATION_TOKEN = /^[A-Za-z0-9_-]{43}$/;

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, MatButton, MatRipple, AuthPanel, Feedback],
  templateUrl: './app.html',
  host: {
    '(window:hashchange)': 'captureFragment()',
    '(document:click)': 'closeProfileOnOutsideClick($event)',
  },
})
export class App {
  protected readonly i18n = inject(Localization);
  protected readonly cookieNoticeVisible = signal(this.showCookieNotice());

  private showCookieNotice(): boolean {
    try {
      return localStorage.getItem('family-finance-cookie-notice') !== 'dismissed';
    } catch {
      return true;
    }
  }

  protected dismissCookieNotice(): void {
    this.cookieNoticeVisible.set(false);
    try {
      localStorage.setItem('family-finance-cookie-notice', 'dismissed');
    } catch {
      // The notice stays dismissed for this visit when storage is unavailable.
    }
  }
  protected readonly api = inject(Api);
  protected readonly currentTitle = signal('Dashboard');
  protected readonly navigation = [
    { label: 'Dashboard', path: '/dashboard', icon: 'm3 10 9-7 9 7M5 9v11h14V9M10 20v-6h4v6' },
    { label: 'Accounts', path: '/accounts', icon: 'M3 7h18v12H3zM3 10h18M16 15h2' },
    {
      label: 'Transactions',
      path: '/transactions',
      icon: 'M4 7h15l-3-3M20 17H5l3 3M19 7l-3 3M5 17l3-3',
    },
    { label: 'Budgets', path: '/budgets', icon: 'M4 4h16v16H4zM8 8h8M8 12h8M8 16h5' },
    {
      label: 'Reserves',
      path: '/reserves',
      icon: 'M4 10h16v10H4zM7 10V7a5 5 0 0 1 10 0v3M12 14v3',
    },
    { label: 'Reports', path: '/reports', icon: 'M4 20h16M6 17v-5M12 17V5M18 17V9' },
  ];
  protected changeLanguage(event: Event): void {
    this.i18n.set((event.target as HTMLSelectElement).value as 'en' | 'ru' | 'sr');
  }
  protected selectHousehold(event: Event): void {
    this.api.selectedId.set((event.target as HTMLSelectElement).value);
  }
  protected closeProfileOnFocusExit(event: FocusEvent, profile: HTMLDetailsElement): void {
    const destination = event.relatedTarget;
    // A touch tap can blur the summary before its target receives the click.
    if (profile.open && destination instanceof Node && !profile.contains(destination)) {
      profile.open = false;
    }
  }
  protected closeProfileOnOutsideClick(event: MouseEvent): void {
    const profile = this.profile()?.nativeElement;
    if (profile?.open && event.target instanceof Node && !profile.contains(event.target)) {
      profile.open = false;
    }
  }
  protected closeProfileAfterLink(event: MouseEvent, profile: HTMLDetailsElement): void {
    if (
      !profile.open ||
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey ||
      !(event.target instanceof Element)
    )
      return;
    const link = event.target.closest('a[href]');
    if (!link) return;
    const focusedLink = link.contains(this.document.activeElement);
    profile.open = false;
    if (focusedLink) profile.querySelector('summary')?.focus();
  }
  protected closeProfile(event: Event, profile: HTMLDetailsElement): void {
    if (!profile.open) return;
    event.preventDefault();
    profile.open = false;
    profile.querySelector('summary')?.focus();
  }
  private readonly router = inject(Router);
  private readonly document = inject(DOCUMENT);
  private readonly renderer = inject(Renderer2);
  private readonly injector = inject(Injector);
  private readonly content = viewChild.required<ElementRef<HTMLElement>>('content');
  private readonly profile = viewChild<ElementRef<HTMLDetailsElement>>('profile');
  private pendingResultFocus: ActionFocus | null = null;
  private invitationFocus: ActionFocus | null = null;
  protected readonly invitationStatus = signal('');
  protected readonly config = signal<AuthConfig | null>(null);
  protected readonly loading = signal(true);
  protected readonly error = signal('');
  protected readonly invite = signal('');
  protected readonly authLink = signal<{
    purpose: 'register' | 'verify' | 'recover';
    token: string;
  } | null>(null);
  protected readonly invalidInvitation = signal(false);
  protected readonly accepting = signal(false);
  constructor() {
    const storedInvitation = sessionStorage.getItem('family-invite');
    if (storedInvitation !== null) {
      if (INVITATION_TOKEN.test(storedInvitation)) this.invite.set(storedInvitation);
      else sessionStorage.removeItem('family-invite');
    }
    this.captureFragment();
    inject(DestroyRef).onDestroy(() => {
      this.pendingResultFocus?.release();
      this.clearInvitationStatus();
    });
    effect(() => {
      document.documentElement.lang =
        this.i18n.language() === 'sr' ? 'sr-Latn' : this.i18n.language();
      document.title = `${this.i18n.t(this.currentTitle())} | Family Finance`;
    });
    this.router.events.pipe(takeUntilDestroyed()).subscribe((event) => {
      if (event instanceof NavigationStart) {
        this.invitationFocus?.release();
        this.invitationFocus = null;
      }
      if (event instanceof NavigationEnd) {
        document.querySelector<HTMLDetailsElement>('.profile-menu')?.removeAttribute('open');
        const path = event.urlAfterRedirects.split(/[?#]/)[0];
        this.currentTitle.set(
          path === '/transactions/import'
            ? 'Import transactions'
            : path === '/settings'
              ? 'Household settings'
              : path === '/categories'
                ? 'Categories'
                : (this.navigation.find((item) => item.path === path)?.label ?? 'Dashboard'),
        );
        setTimeout(() => {
          if (this.api.session()) document.querySelector<HTMLElement>('.content h1')?.focus();
        });
        const [url, fragment] = event.urlAfterRedirects.split('#');
        if (
          new URLSearchParams(fragment).has('invite') ||
          new URLSearchParams(fragment).has('auth')
        ) {
          this.captureFragment();
          void this.router.navigateByUrl(url, { replaceUrl: true });
        }
      }
    });
    void this.load();
  }
  protected captureFragment(): void {
    const params = new URLSearchParams(location.hash.slice(1));
    if (params.has('auth')) {
      const purpose = params.get('auth');
      const token = params.get('token');
      history.replaceState(history.state, '', location.pathname + location.search);
      if (
        (purpose === 'register' || purpose === 'verify' || purpose === 'recover') &&
        token &&
        /^[0-9a-f]{64}$/.test(token)
      ) {
        this.authLink.set({ purpose, token });
      } else {
        this.authLink.set({ purpose: 'verify', token: '' });
      }
      return;
    }
    this.captureInvitation();
  }
  protected captureInvitation(): void {
    const invitation = new URLSearchParams(location.hash.slice(1)).get('invite');
    if (invitation === null) return;
    history.replaceState(history.state, '', location.pathname + location.search);
    if (!INVITATION_TOKEN.test(invitation)) {
      this.invalidInvitation.set(true);
      return;
    }
    this.invalidInvitation.set(false);
    this.clearInvitationStatus();
    sessionStorage.setItem('family-invite', invitation);
    this.invite.set(invitation);
  }
  protected reloadPage(): void {
    location.reload();
  }
  protected retry(event: Event): void {
    this.pendingResultFocus?.release();
    this.pendingResultFocus = captureActionFocus(
      this.document,
      this.renderer,
      event.currentTarget as HTMLElement,
    );
    void this.load();
  }
  protected focusAfterAction(focus: ActionFocus): void {
    this.pendingResultFocus?.release();
    this.pendingResultFocus = focus;
    this.focusResult();
  }
  protected focusResult(): void {
    const request = this.pendingResultFocus;
    if (!request) return;
    afterNextRender(
      () => {
        if (this.pendingResultFocus !== request || this.loading()) return;
        const selector = this.api.session() ? 'h1' : '#startup-error, h1';
        const target = this.content().nativeElement.querySelector<HTMLElement>(selector);
        if (!target && request.retained) return;
        this.pendingResultFocus = null;
        if (this.invitationFocus === request) this.invitationFocus = null;
        const retained = request.retained;
        request.release();
        if (retained) target?.focus();
      },
      { injector: this.injector },
    );
  }
  private async load(): Promise<void> {
    this.loading.set(true);
    this.error.set('');
    try {
      const config = await this.api.request<AuthConfig>('/auth/config');
      this.config.set(config);
      if (config.configured) {
        try {
          await this.api.refreshSession();
        } catch (e) {
          if (!(e instanceof ApiError && e.status === 401)) throw e;
          await this.api.handleError(e);
        }
      } else {
        this.api.session.set(null);
        this.api.selectedId.set(null);
      }
    } catch (e) {
      await this.showRequestError(e);
    } finally {
      this.loading.set(false);
      this.focusResult();
    }
  }
  protected async logout(): Promise<void> {
    try {
      await this.api.request('/auth/logout', 'POST');
    } catch (e) {
      await this.showRequestError(e);
      return;
    }
    this.clearInvitationStatus();
    this.api.session.set(null);
    this.api.selectedId.set(null);
  }
  protected async accept(event: Event): Promise<void> {
    const token = this.invite();
    if (!token || this.accepting()) return;
    this.captureInvitationFocus(event);
    const focus = this.invitationFocus;
    this.accepting.set(true);
    this.error.set('');
    try {
      const h = await this.api.request<{ id: string }>('/invitations/accept', 'POST', { token });
      if (this.invite() === token) {
        this.finishInvitation('Invitation accepted. You joined the household.');
      }
      await this.api.refreshSession(h.id);
    } catch (e) {
      await this.showRequestError(e);
    } finally {
      this.accepting.set(false);
      if (this.invitationFocus === focus && this.pendingResultFocus !== focus) {
        focus?.release();
        this.invitationFocus = null;
      }
    }
  }
  private async showRequestError(error: unknown): Promise<void> {
    const message = await this.api.handleError(error);
    this.error.set(message === this.api.sessionNotice() ? '' : message);
  }
  protected dismissInvite(event: Event): void {
    if (this.accepting()) return;
    this.captureInvitationFocus(event);
    this.finishInvitation('Invitation dismissed.');
  }

  private captureInvitationFocus(event: Event): void {
    this.invitationFocus?.release();
    this.invitationFocus = captureActionFocus(
      this.document,
      this.renderer,
      event.currentTarget as HTMLElement,
    );
  }

  private finishInvitation(message: string): void {
    sessionStorage.removeItem('family-invite');
    this.invite.set('');
    this.invitationStatus.set(message);
    const focus = this.invitationFocus;
    if (focus?.retained) this.focusAfterAction(focus);
    else this.invitationFocus = null;
  }

  private clearInvitationStatus(): void {
    this.invitationFocus?.release();
    this.invitationFocus = null;
    this.invitationStatus.set('');
  }
}
