import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { App } from './app';
import { Api, ApiError } from './core/api';

@Component({ template: '<h1 tabindex="-1">Protected test page</h1>' })
class ProtectedTestPage {}

beforeEach(() => localStorage.setItem('family-finance-language', 'en'));
afterEach(() => localStorage.removeItem('family-finance-language'));

describe('household session', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
  });
  it('shows an unavailable state when sign-in is unconfigured', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ configured: false, signInUrl: null, signOutUrl: null }), {
        status: 200,
      }),
    );
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter([])],
    }).compileComponents();
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain('Sign-in is temporarily unavailable');
    });
    expect(fixture.nativeElement.textContent).toContain('Sign-in is temporarily unavailable');
    expect(fixture.nativeElement.querySelector('a[href*="login"]')).toBeNull();
  });
  it('registers with matching passwords and shows the email instruction', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).endsWith('/auth/config'))
        return new Response(
          JSON.stringify({ configured: true, signInUrl: null, signOutUrl: null }),
        );
      if (String(url).endsWith('/auth/register'))
        return new Response(JSON.stringify({ user: { email: 'a@example.com' } }), { status: 201 });
      if (
        String(url).endsWith('/session') &&
        fetchMock.mock.calls.some(([path]) => String(path).endsWith('/auth/register'))
      ) {
        return new Response(JSON.stringify({ user: { email: 'a@example.com' }, households: [] }));
      }
      return new Response('{}', { status: 401 });
    });
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter([{ path: 'accounts', component: ProtectedTestPage }])],
    }).compileComponents();
    const fixture = TestBed.createComponent(App);
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/accounts?create=1');
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain('Create account');
    });
    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('[role="alert"]')).toBeNull();
    const button = Array.from(element.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Create account',
    )!;
    button.click();
    fixture.detectChanges();
    const set = (selector: string, value: string) => {
      const input = element.querySelector<HTMLInputElement>(selector)!;
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    set('#auth-email', 'a@example.com');
    set('#auth-password', 'longpassword123');
    set('#auth-confirmation', 'differentpassword');
    element.querySelector<HTMLButtonElement>('app-auth-panel button[type="submit"]')!.focus();
    element
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await fixture.whenStable();
    expect(element.textContent).toContain('Passwords do not match');
    const confirmation = element.querySelector<HTMLInputElement>('#auth-confirmation')!;
    expect(document.activeElement).toBe(confirmation);
    expect(confirmation.getAttribute('aria-invalid')).toBe('true');
    const error = element.querySelector('mat-error')!;
    expect(confirmation.getAttribute('aria-describedby')?.split(' ')).toContain(error.id);
    expect(error.textContent).toContain('Passwords do not match');
    expect(fetchMock).not.toHaveBeenCalledWith('/api/v1/auth/register', expect.anything());

    set('#auth-confirmation', 'stilldifferent');
    await fixture.whenStable();
    expect(confirmation.getAttribute('aria-invalid')).toBe('true');
    set('#auth-confirmation', 'longpassword123');
    await fixture.whenStable();
    expect(confirmation.getAttribute('aria-invalid')).toBe('false');
    expect(confirmation.hasAttribute('aria-describedby')).toBe(false);
    expect(element.querySelector('mat-error')).toBeNull();
    element
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await fixture.whenStable();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/auth/register',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ email: 'a@example.com', password: 'longpassword123' }),
      }),
    );
    expect(TestBed.inject(Api).session()).toBeNull();
    expect(element.textContent).toContain('15 minutes');
    expect(router.url).toBe('/accounts?create=1');
  });
  it('explains a session expiry once and restores the same route after signing in again', async () => {
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    const expiredMessage = 'Your session has ended. Please sign in again.';
    const unsigned = () => json({ error: { code: 'UNAUTHENTICATED' } }, 401);
    let signedIn = true;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
      const path = String(url);
      if (path.endsWith('/auth/config')) return json({ configured: true });
      if (path.endsWith('/session')) {
        return signedIn
          ? json({ user: { email: 'a@example.com' }, households: [{ id: 'household' }] })
          : unsigned();
      }
      if (path.endsWith('/auth/login')) {
        if (JSON.parse(String(options?.body)).password !== 'valid-password') {
          return json({ error: { code: 'INVALID_CREDENTIALS' } }, 401);
        }
        signedIn = true;
        return json({ user: { email: 'a@example.com' } });
      }
      if (path.endsWith('/auth/logout')) {
        signedIn = false;
        return new Response(null, { status: 204 });
      }
      return unsigned();
    });
    TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter([{ path: 'accounts', component: ProtectedTestPage }])],
    });
    const fixture = TestBed.createComponent(App);
    const element = fixture.nativeElement as HTMLElement;
    const router = TestBed.inject(Router);
    const api = TestBed.inject(Api);
    await router.navigateByUrl('/accounts?create=1');
    await fixture.whenStable();
    expect(element.textContent).toContain('Protected test page');
    expect(element.textContent).not.toContain(expiredMessage);

    signedIn = false;
    const handleProtectedRequest = (path: string) =>
      api.request(path).catch((error: unknown) => api.handleError(error));
    await Promise.all([
      handleProtectedRequest('/households/household/accounts'),
      handleProtectedRequest('/households/household/members'),
    ]);
    await fixture.whenStable();
    const alerts = () =>
      Array.from(element.querySelectorAll('[role="alert"]'), (alert) => alert.textContent?.trim());
    expect(router.url).toBe('/accounts?create=1');
    expect(element.textContent).not.toContain('Protected test page');
    expect(alerts()).toEqual([expiredMessage]);

    const button = (text: string) =>
      Array.from(element.querySelectorAll('button')).find(
        (item) => item.textContent?.trim() === text,
      )!;
    button('Sign in').click();
    await fixture.whenStable();
    const submit = async (password: string) => {
      element.querySelector<HTMLInputElement>('#auth-email')!.value = 'a@example.com';
      element.querySelector<HTMLInputElement>('#auth-password')!.value = password;
      element.querySelector<HTMLButtonElement>('app-auth-panel button[type="submit"]')!.focus();
      element
        .querySelector('app-auth-panel form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await fixture.whenStable();
    };
    await submit('wrong-password');
    expect(alerts()).toEqual([expiredMessage, 'Invalid email or password.']);
    expect(document.activeElement).toBe(element.querySelector('#auth-email'));

    await submit('valid-password');
    expect(router.url).toBe('/accounts?create=1');
    expect(element.textContent).toContain('Protected test page');
    expect(alerts()).toEqual([]);
    expect(document.activeElement?.textContent).toBe('Protected test page');

    button('Sign out').click();
    await fixture.whenStable();
    expect(element.querySelector('app-auth-panel')).not.toBeNull();
    expect(alerts()).toEqual([]);
  });
  it('focuses the result of startup retry, including a deferred sign-in panel', async () => {
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    const responses = [
      json({ error: { code: 'REQUEST_FAILED' } }, 503),
      json({ error: { code: 'REQUEST_FAILED' } }, 503),
      json({ configured: false }),
      json({ configured: true }),
    ];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) =>
      String(url).endsWith('/auth/config') ? responses.shift()! : json({}, 401),
    );
    TestBed.configureTestingModule({ imports: [App], providers: [provideRouter([])] });
    const fixture = TestBed.createComponent(App);
    const element = fixture.nativeElement as HTMLElement;
    const button = (text: string) =>
      Array.from(element.querySelectorAll('button')).find(
        (item) => item.textContent?.trim() === text,
      )!;
    const retry = async (label: string) => {
      button(label).focus();
      button(label).click();
      await fixture.whenStable();
    };
    await fixture.whenStable();
    expect(element.querySelector('#startup-error')).not.toBeNull();
    expect(document.activeElement).not.toBe(element.querySelector('#startup-error'));

    await retry('Retry');
    expect(document.activeElement).toBe(element.querySelector('#startup-error'));
    await retry('Retry');
    expect(document.activeElement).toBe(element.querySelector('.welcome h1'));
    expect(button('Try again')).toBeDefined();
    await retry('Try again');
    expect(document.activeElement).toBe(element.querySelector('app-auth-panel h1'));
    expect(button('Sign in')).toBeDefined();
  });

  it('focuses a server alert while allowing the user to move focus during submission', async () => {
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    let respond!: (response: Response) => void;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).endsWith('/auth/config')) return json({ configured: true });
      if (String(url).endsWith('/session')) return json({}, 401);
      return new Promise((resolve) => (respond = resolve));
    });
    TestBed.configureTestingModule({ imports: [App], providers: [provideRouter([])] });
    const fixture = TestBed.createComponent(App);
    const element = fixture.nativeElement as HTMLElement;
    await fixture.whenStable();
    element.querySelector<HTMLButtonElement>('app-auth-panel .auth-choices button')!.click();
    await fixture.whenStable();
    const email = element.querySelector<HTMLInputElement>('#auth-email')!;
    const password = element.querySelector<HTMLInputElement>('#auth-password')!;
    email.value = 'a@example.com';
    password.value = 'valid-password';
    const submit = () => {
      element.querySelector<HTMLButtonElement>('app-auth-panel button[type="submit"]')!.focus();
      element
        .querySelector('app-auth-panel form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    };

    submit();
    respond(json({ error: { code: 'RATE_LIMITED' } }, 429));
    await fixture.whenStable();
    const alert = element.querySelector('#auth-submit-error');
    expect(alert?.textContent).toContain('Too many requests. Please try again later.');
    expect(document.activeElement).toBe(alert);

    submit();
    await fixture.whenStable();
    email.focus();
    respond(json({ error: { code: 'REQUEST_FAILED' } }, 503));
    await fixture.whenStable();
    expect(element.querySelector('#auth-submit-error')?.textContent).toContain(
      'Something went wrong. Please try again.',
    );
    expect(document.activeElement).toBe(email);
  });

  it('keeps Profile usable across touch-style blur, focus exit, link activation, and outside clicks', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async (url) =>
        new Response(
          JSON.stringify(
            String(url).endsWith('/auth/config')
              ? { configured: true }
              : { user: { email: 'a@example.com' }, households: [] },
          ),
        ),
    );
    TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter([{ path: 'settings', component: ProtectedTestPage }])],
    });
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    const profile = element.querySelector<HTMLDetailsElement>('.profile-menu')!;
    const summary = profile.querySelector('summary')!;
    const firstLink = profile.querySelector('a')!;
    const language = element.querySelector<HTMLSelectElement>('#app-language')!;

    summary.focus();
    profile.open = true;
    firstLink.focus();
    expect(profile.open).toBe(true);
    summary.focus();
    expect(profile.open).toBe(true);

    language.focus();
    expect(profile.open).toBe(false);
    expect(document.activeElement).toBe(language);

    summary.focus();
    profile.open = true;
    firstLink.focus();
    firstLink.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(profile.open).toBe(false);
    expect(document.activeElement).toBe(summary);

    profile.open = true;
    summary.blur();
    expect(profile.open).toBe(true);
    firstLink.click();
    await fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe('/settings');
    expect(profile.open).toBe(false);
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(element.querySelector('.content h1')),
    );

    summary.focus();
    profile.open = true;
    firstLink.focus();
    firstLink.click();
    await fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe('/settings');
    expect(profile.open).toBe(false);
    expect(document.activeElement).toBe(summary);

    profile.open = true;
    summary.blur();
    expect(profile.open).toBe(true);
    element.querySelector<HTMLElement>('.content h1')!.click();
    expect(profile.open).toBe(false);
  });

  it('preserves a selected household only while it remains in the session', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          user: { email: 'a@example.com' },
          households: [{ id: 'one' }, { id: 'two' }],
        }),
      ),
    );
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ user: { email: 'a@example.com' }, households: [{ id: 'one' }] }),
      ),
    );
    const api = TestBed.inject(Api);
    await api.refreshSession('two');
    expect(api.selectedId()).toBe('two');
    await api.refreshSession();
    expect(api.selectedId()).toBe('one');
  });
  it('carries the expiry notice when a missing household refresh returns 401', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ user: { email: 'a@example.com' }, households: [{ id: 'old' }] }),
      ),
    );
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { code: 'UNAUTHENTICATED' } }), { status: 401 }),
    );
    const api = TestBed.inject(Api);
    await api.refreshSession();
    const message = await api.handleError(new ApiError('HOUSEHOLD_NOT_FOUND', 'Missing', 404));

    expect(api.sessionNotice()).toBe('Your session has ended. Please sign in again.');
    expect(message).toBe(api.sessionNotice());
    expect(api.session()).toBeNull();
    expect(api.selectedId()).toBeNull();
  });
  it('turns structured API failures into actionable errors', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({ error: { code: 'HOUSEHOLD_FULL', message: 'Household is full' } }),
        { status: 409 },
      ),
    );
    const api = TestBed.inject(Api);
    await expect(
      api.request('/households/x/invitations', 'POST', { email: 'b@example.com' }),
    ).rejects.toMatchObject({ code: 'HOUSEHOLD_FULL', status: 409 });
    api.selectedId.set('stale');
    expect(await api.handleError(new ApiError('UNAUTHENTICATED', 'No session', 401))).toContain(
      'sign in',
    );
    expect(api.selectedId()).toBeNull();
  });
});

describe('invitation form', () => {
  afterEach(() => vi.restoreAllMocks());
  it('submits the owner invitation through Angular without navigating away', async () => {
    const { Settings } = await import('./features/settings/settings');
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    const household = {
      id: 'household',
      name: 'Our household',
      baseCurrency: 'RSD',
      timeZone: 'Europe/Belgrade',
      role: 'owner' as const,
      memberId: 'owner',
    };
    const api = TestBed.inject(Api);
    api.session.set({ user: { email: 'owner@example.com' }, households: [household] });
    api.selectedId.set(household.id);
    const request = vi
      .spyOn(api, 'request')
      .mockImplementation(async (path: string, method?: string) => {
        if (method === 'POST') return { token: 'invitation-token' };
        return {
          members: [{ id: 'owner', email: 'owner@example.com', role: 'owner', status: 'active' }],
          invitations: [],
        };
      });
    const fixture = TestBed.createComponent(Settings);
    fixture.detectChanges();
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    const input = element.querySelector<HTMLInputElement>('input[type="email"]')!;
    input.value = 'member@example.com';
    input.dispatchEvent(new Event('input'));
    const form = input.closest('form')!;
    const submit = new Event('submit', { bubbles: true, cancelable: true });
    form.dispatchEvent(submit);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(submit.defaultPrevented).toBe(true);
    expect(request).toHaveBeenCalledWith('/households/household/invitations', 'POST', {
      email: 'member@example.com',
    });
    expect(element.querySelector<HTMLInputElement>('#invite-link')?.value).toContain(
      '/#invite=invitation-token',
    );
  });
});

describe('invitation links', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
    history.replaceState({}, '', '/');
  });
  it.each(['invalid', '', 'a'.repeat(42) + '%2B'])(
    'rejects an invalid cold invitation (%s) without changing the route or query',
    async (token) => {
      const request = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementation(async (url) =>
          String(url).endsWith('/auth/config')
            ? new Response(JSON.stringify({ configured: true }))
            : new Response('{}', { status: 401 }),
        );
      sessionStorage.setItem('family-invite', 'legacy-invalid');
      history.replaceState({}, '', `/reports?month=2026-11#invite=${token}`);
      TestBed.configureTestingModule({ imports: [App], providers: [provideRouter([])] });
      const fixture = TestBed.createComponent(App);
      await fixture.whenStable();
      const element = fixture.nativeElement as HTMLElement;

      expect(location.pathname + location.search + location.hash).toBe('/reports?month=2026-11');
      expect(sessionStorage.getItem('family-invite')).toBeNull();
      expect(element.querySelector('[role="alert"]')?.textContent).toContain(
        'This invitation link is invalid. Ask the owner for a new link.',
      );
      expect(element.querySelector('app-auth-panel')).not.toBeNull();
      expect(element.textContent).not.toContain('You have an invitation.');
      expect(request).not.toHaveBeenCalledWith('/api/v1/invitations/accept', expect.anything());
    },
  );

  it('captures a recovery link with an existing session without submitting it', async () => {
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(
        async (url) =>
          new Response(
            JSON.stringify(
              String(url).endsWith('/auth/config')
                ? { configured: true }
                : { user: { email: 'a@example.com' }, households: [] },
            ),
          ),
      );
    const token = 'a'.repeat(64);
    history.replaceState({}, '', `/#auth=recover&token=${token}`);
    TestBed.configureTestingModule({ imports: [App], providers: [provideRouter([])] });
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    expect(location.hash).toBe('');
    expect(fixture.nativeElement.querySelector('#auth-password')).not.toBeNull();
    expect(sessionStorage.getItem('family-invite')).toBeNull();
    expect(request).not.toHaveBeenCalledWith('/api/v1/auth/recover', expect.anything());
    expect(request).not.toHaveBeenCalledWith('/api/v1/auth/confirm', expect.anything());
  });

  it('preserves a valid cold invite and does not replace it with an invalid warm link', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async (url) =>
        new Response(
          JSON.stringify(
            String(url).endsWith('/auth/config')
              ? { configured: true }
              : { user: { email: 'a@example.com' }, households: [] },
          ),
        ),
    );
    const token = 'a'.repeat(43);
    history.replaceState({}, '', `/reports?month=2026-11#invite=${token}`);
    TestBed.configureTestingModule({ imports: [App], providers: [provideRouter([])] });
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('.invite-review')).not.toBeNull();
    expect(sessionStorage.getItem('family-invite')).toBe(token);
    expect(location.hash).toBe('');

    history.replaceState({}, '', '/reports?month=2026-11#invite=invalid');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await fixture.whenStable();
    expect(sessionStorage.getItem('family-invite')).toBe(token);
    expect(location.hash).toBe('');
    expect(element.querySelector('[role="alert"]')?.textContent).toContain(
      'This invitation link is invalid.',
    );
  });

  it.each(['dismiss', 'accept', 'move focus while accepting'])(
    'keeps the protected route and reports the outcome when users %s an invitation',
    async (action) => {
      const token = 'a'.repeat(43);
      sessionStorage.setItem('family-invite', token);
      const session = { user: { email: 'a@example.com' }, households: [{ id: 'joined' }] };
      let complete!: (response: Response) => void;
      const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
        if (String(url).endsWith('/invitations/accept')) {
          return new Promise((resolve) => (complete = resolve));
        }
        return new Response(
          JSON.stringify(String(url).endsWith('/auth/config') ? { configured: true } : session),
        );
      });
      TestBed.configureTestingModule({
        imports: [App],
        providers: [provideRouter([{ path: 'reports', component: ProtectedTestPage }])],
      });
      const fixture = TestBed.createComponent(App);
      const router = TestBed.inject(Router);
      await router.navigateByUrl('/reports?month=2026-11');
      await fixture.whenStable();
      const element = fixture.nativeElement as HTMLElement;
      await vi.waitFor(() =>
        expect(document.activeElement).toBe(element.querySelector('.content h1')),
      );
      const liveStatus = element.querySelector<HTMLElement>('.content [role="status"]');
      expect(liveStatus?.textContent?.trim()).toBe('');
      const buttons = element.querySelectorAll<HTMLButtonElement>('.invite-review button');
      const [accept, dismiss] = buttons;
      const control = action === 'dismiss' ? dismiss : accept;
      control.focus();
      control.click();
      await fixture.whenStable();

      if (action !== 'dismiss') {
        expect(document.activeElement).toBe(accept);
        expect(accept.getAttribute('aria-disabled')).toBe('true');
        expect(dismiss.getAttribute('aria-disabled')).toBe('true');
        dismiss.click();
        expect(sessionStorage.getItem('family-invite')).toBe(token);
        accept.click();
        expect(
          fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/invitations/accept')),
        ).toHaveLength(1);
        if (action === 'move focus while accepting') {
          element.querySelector<HTMLSelectElement>('#app-language')!.focus();
        }
        complete(new Response(JSON.stringify({ id: 'joined' })));
        await fixture.whenStable();
      }
      const outcome = element.querySelector<HTMLElement>('.content [role="status"]');
      expect(outcome).toBe(liveStatus);
      expect(outcome?.textContent?.trim()).toBe(
        action === 'dismiss'
          ? 'Invitation dismissed.'
          : 'Invitation accepted. You joined the household.',
      );
      expect(document.activeElement).toBe(
        action === 'move focus while accepting'
          ? element.querySelector('#app-language')
          : element.querySelector('.content h1'),
      );
      expect(router.url).toBe('/reports?month=2026-11');
      expect(sessionStorage.getItem('family-invite')).toBeNull();
      expect(element.querySelector('.invite-review')).toBeNull();

      history.replaceState({}, '', `/reports?month=2026-11#invite=${'b'.repeat(43)}`);
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      await fixture.whenStable();
      expect(element.querySelector('.invite-review')).not.toBeNull();
      expect(liveStatus?.textContent?.trim()).toBe('');
    },
  );

  it('captures a new fragment invitation and removes it from the address bar', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ configured: false, signInUrl: null, signOutUrl: null })),
    );
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter([])],
    }).compileComponents();
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    await fixture.whenStable();
    const token = 'a'.repeat(43);
    history.replaceState({}, '', `/#invite=${token}`);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    fixture.detectChanges();
    expect(sessionStorage.getItem('family-invite')).toBe(token);
    expect(location.hash).toBe('');
  });
});

describe('cookie notice', () => {
  const key = 'family-finance-cookie-notice';
  beforeEach(() => {
    localStorage.removeItem(key);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ configured: false })),
    );
    TestBed.configureTestingModule({ imports: [App], providers: [provideRouter([])] });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.removeItem(key);
  });

  it('shows on first visit and remembers dismissal', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const notice = fixture.nativeElement.querySelector('.cookie-notice') as HTMLElement;
    expect(notice.textContent).toContain('Cookies keep you signed in');
    notice.querySelector('button')!.click();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.cookie-notice')).toBeNull();
    expect(localStorage.getItem(key)).toBe('dismissed');
    fixture.destroy();
    const nextVisit = TestBed.createComponent(App);
    await nextVisit.whenStable();
    expect(nextVisit.nativeElement.querySelector('.cookie-notice')).toBeNull();
  });

  it('can be dismissed when local storage is blocked', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation((name) => {
      if (name === key) throw new DOMException('Blocked');
      return null;
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Blocked');
    });
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const button = fixture.nativeElement.querySelector('.cookie-notice button') as HTMLButtonElement;
    expect(button).not.toBeNull();
    button.click();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.cookie-notice')).toBeNull();
  });
});
