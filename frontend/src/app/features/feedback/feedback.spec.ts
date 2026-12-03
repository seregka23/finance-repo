import { OverlayContainer } from '@angular/cdk/overlay';
import { TestbedHarnessEnvironment } from '@angular/cdk/testing/testbed';
import { TestBed } from '@angular/core/testing';
import { MATERIAL_ANIMATIONS } from '@angular/material/core';
import { MatDialogHarness } from '@angular/material/dialog/testing';
import { vi } from 'vitest';
import { Api, ApiError } from '../../core/api';
import { Feedback } from './feedback';

describe('feedback', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [{ provide: MATERIAL_ANIMATIONS, useValue: { animationsDisabled: true } }],
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it('keeps valid screenshots in the draft, sends the selected bytes, and clears them on success', async () => {
    const request = vi.spyOn(TestBed.inject(Api), 'request');
    request.mockRejectedValueOnce(new ApiError('INVALID_SCREENSHOTS', 'Invalid screenshot', 400));
    request.mockResolvedValueOnce({
      issueNumber: 42,
      issueUrl: 'https://github.com/seregka23/finance-repo/issues/42',
    });
    const fixture = TestBed.createComponent(Feedback);
    await fixture.whenStable();
    const trigger: HTMLButtonElement = fixture.nativeElement.querySelector('button');
    const overlay = TestBed.inject(OverlayContainer).getContainerElement();
    const dialogs = TestbedHarnessEnvironment.documentRootLoader(fixture);
    const select = (files: File[]) => {
      const input = overlay.querySelector<HTMLInputElement>('input[type=file]')!;
      Object.defineProperty(input, 'files', { configurable: true, value: files });
      input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const submit = () => overlay.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
    trigger.click();
    await fixture.whenStable();
    select([new File(['svg'], 'blocked.svg', { type: 'image/svg+xml' })]);
    await fixture.whenStable();
    expect(overlay.querySelector('[role=alert]')?.textContent).toContain('Choose up to 3');
    select([
      new File(['png'], 'keep.png', { type: 'image/png' }),
      new File(['webp'], 'remove.webp', { type: 'image/webp' }),
    ]);
    await fixture.whenStable();
    await (await dialogs.getHarness(MatDialogHarness)).close();
    trigger.click();
    await fixture.whenStable();
    expect(overlay.querySelector('.screenshot-list')?.textContent).toContain('keep.png');
    overlay.querySelector<HTMLButtonElement>('button[aria-label="Remove remove.webp"]')!.click();
    await fixture.whenStable();
    expect(overlay.querySelector('.screenshot-list')?.textContent).not.toContain('remove.webp');

    for (const [id, value] of [
      ['feedback-title', 'A useful title'],
      ['feedback-message', 'A useful message'],
    ]) {
      const field = overlay.querySelector<HTMLInputElement | HTMLTextAreaElement>(`#${id}`)!;
      field.value = value;
      field.dispatchEvent(new Event('input', { bubbles: true }));
    }
    await fixture.whenStable();
    submit();
    await vi.waitFor(() => {
      expect(overlay.querySelector('[role=alert]')?.textContent).toContain(
        'Could not attach the screenshots',
      );
    });
    const payload = {
      title: 'A useful title',
      message: 'A useful message',
      screenshots: [{ contentType: 'image/png', data: 'cG5n' }],
    };
    expect(request).toHaveBeenNthCalledWith(1, '/feedback', 'POST', payload);
    expect(overlay.querySelector('.screenshot-list')?.textContent).toContain('keep.png');

    submit();
    await vi.waitFor(() => expect(overlay.querySelector('#feedback-issue-link')).not.toBeNull());
    expect(request).toHaveBeenNthCalledWith(2, '/feedback', 'POST', payload);
    await (await dialogs.getHarness(MatDialogHarness)).close();
    trigger.click();
    await fixture.whenStable();
    expect(overlay.querySelector('.screenshot-list')).toBeNull();
  });

  it('sends only trimmed text once and displays the verified issue link', async () => {
    const api = TestBed.inject(Api);
    let resolve!: (value: { issueNumber: number; issueUrl: string }) => void;
    const request = vi.spyOn(api, 'request').mockReturnValue(
      new Promise((r) => {
        resolve = r;
      }),
    );
    const fixture = TestBed.createComponent(Feedback);
    fixture.detectChanges();
    const trigger = fixture.nativeElement.querySelector('button') as HTMLButtonElement;
    trigger.click();
    await fixture.whenStable();
    const el = TestBed.inject(OverlayContainer).getContainerElement();
    const title = el.querySelector<HTMLInputElement>('#feedback-title')!;
    const message = el.querySelector<HTMLTextAreaElement>('#feedback-message')!;
    title.value = '  A useful title  ';
    title.dispatchEvent(new Event('input'));
    message.value = '  A useful message  ';
    message.dispatchEvent(new Event('input'));
    const form = el.querySelector('form')!;
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith('/feedback', 'POST', {
      title: 'A useful title',
      message: 'A useful message',
    });
    resolve({ issueNumber: 42, issueUrl: 'https://github.com/seregka23/finance-repo/issues/42' });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(el.querySelector('a')?.getAttribute('href')).toBe(
      'https://github.com/seregka23/finance-repo/issues/42',
    );
    expect(el.textContent).toContain('View issue #42');
    const dialogs = TestbedHarnessEnvironment.documentRootLoader(fixture);
    await (await dialogs.getHarness(MatDialogHarness)).close();
    expect(document.activeElement).toBe(trigger);
    trigger.click();
    await fixture.whenStable();
    expect(el.querySelector<HTMLInputElement>('#feedback-title')?.value).toBe('');
    expect(el.querySelector<HTMLTextAreaElement>('#feedback-message')?.value).toBe('');
    expect(el.querySelector('mat-error')).toBeNull();
  });
  it('describes length ranges before submit and restores hints after correcting field errors', async () => {
    const request = vi.spyOn(TestBed.inject(Api), 'request').mockResolvedValue({
      issueNumber: 42,
      issueUrl: 'https://github.com/seregka23/finance-repo/issues/42',
    });
    const fixture = TestBed.createComponent(Feedback);
    await fixture.whenStable();
    const trigger = fixture.nativeElement.querySelector('button') as HTMLButtonElement;
    trigger.click();
    await fixture.whenStable();
    const overlay = TestBed.inject(OverlayContainer).getContainerElement();
    const title = overlay.querySelector<HTMLInputElement>('#feedback-title')!;
    const message = overlay.querySelector<HTMLTextAreaElement>('#feedback-message')!;
    const form = overlay.querySelector('form')!;
    const submit = overlay.querySelector<HTMLButtonElement>('button[type=submit]')!;
    const type = (field: HTMLInputElement | HTMLTextAreaElement, value: string) => {
      field.value = value;
      field.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const send = async () => {
      submit.focus();
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await fixture.whenStable();
    };
    const expectFieldError = (field: HTMLElement, copy: string) => {
      expect(field.getAttribute('aria-invalid')).toBe('true');
      const error = field.closest('mat-form-field')?.querySelector('mat-error');
      expect(error?.textContent?.trim()).toBe(copy);
      expect(field.getAttribute('aria-describedby')?.split(' ')).toContain(error?.id);
    };

    const expectHint = (field: HTMLElement, copy: string) => {
      const hint = field.closest('mat-form-field')?.querySelector('mat-hint');
      expect(hint?.textContent?.trim()).toBe(copy);
      expect(field.getAttribute('aria-describedby')).toBe(hint?.id);
    };

    expectHint(title, 'Use 5 to 100 characters.');
    expectHint(message, 'Use 10 to 2000 characters.');
    type(title, '  Four  ');
    type(message, '  Ninechars  ');
    await send();
    expect(document.activeElement).toBe(title);
    expectFieldError(title, 'Enter a title of 5–100 characters.');
    expectFieldError(message, 'Enter a message of 10–2000 characters.');
    expect(request).not.toHaveBeenCalled();

    type(title, '  Valid title  ');
    await fixture.whenStable();
    expect(title.getAttribute('aria-invalid')).toBe('false');
    expectHint(title, 'Use 5 to 100 characters.');
    await send();
    expect(document.activeElement).toBe(message);
    expect(request).not.toHaveBeenCalled();

    type(message, '');
    await fixture.whenStable();
    expectFieldError(message, 'Enter a message of 10–2000 characters.');

    type(message, '  Valid message  ');
    await fixture.whenStable();
    expect(message.getAttribute('aria-invalid')).toBe('false');
    expectHint(message, 'Use 10 to 2000 characters.');
    await send();
    expect(request).toHaveBeenCalledExactlyOnceWith('/feedback', 'POST', {
      title: 'Valid title',
      message: 'Valid message',
    });
  });
  it('keeps Send focused through a pending request and a rate-limit error', async () => {
    let reject!: (reason: ApiError) => void;
    const request = vi.spyOn(TestBed.inject(Api), 'request').mockReturnValue(
      new Promise((_, rejectRequest) => {
        reject = rejectRequest;
      }),
    );
    const fixture = TestBed.createComponent(Feedback);
    await fixture.whenStable();
    fixture.nativeElement.querySelector('button').click();
    await fixture.whenStable();
    const overlay = TestBed.inject(OverlayContainer).getContainerElement();
    const title = overlay.querySelector<HTMLInputElement>('#feedback-title')!;
    const message = overlay.querySelector<HTMLTextAreaElement>('#feedback-message')!;
    const form = overlay.querySelector('form')!;
    const send = overlay.querySelector<HTMLButtonElement>('button[type=submit]')!;
    title.value = 'Useful title';
    title.dispatchEvent(new Event('input', { bubbles: true }));
    message.value = 'Useful feedback message';
    message.dispatchEvent(new Event('input', { bubbles: true }));

    send.focus();
    send.click();
    await fixture.whenStable();
    expect(form.getAttribute('aria-busy')).toBe('true');
    expect(send.getAttribute('aria-disabled')).toBe('true');
    expect(send.disabled).toBe(false);
    expect(document.activeElement).toBe(send);

    send.click();
    form.requestSubmit();
    expect(request).toHaveBeenCalledTimes(1);
    reject(new ApiError('RATE_LIMITED', 'Rate limited', 429));
    await fixture.whenStable();
    expect(overlay.querySelector('[role="alert"]')?.textContent).toContain(
      'Too many feedback submissions. Please wait and try again.',
    );
    expect(form.getAttribute('aria-busy')).toBe('false');
    expect(send.getAttribute('aria-disabled')).not.toBe('true');
    expect(document.activeElement).toBe(send);
    expect(title.value).toBe('Useful title');
    expect(message.value).toBe('Useful feedback message');
  });

  it('keeps a pending draft read-only across dismissal and unlocks it after failure', async () => {
    let reject!: (reason: ApiError) => void;
    const request = vi.spyOn(TestBed.inject(Api), 'request').mockReturnValue(
      new Promise((_, rejectRequest) => {
        reject = rejectRequest;
      }),
    );
    const fixture = TestBed.createComponent(Feedback);
    await fixture.whenStable();
    const trigger: HTMLButtonElement = fixture.nativeElement.querySelector('button');
    trigger.click();
    await fixture.whenStable();
    const overlay = TestBed.inject(OverlayContainer).getContainerElement();
    const title = () => overlay.querySelector<HTMLInputElement>('#feedback-title')!;
    const message = () => overlay.querySelector<HTMLTextAreaElement>('#feedback-message')!;
    title().value = 'Useful title';
    title().dispatchEvent(new Event('input', { bubbles: true }));
    message().value = 'Useful feedback message';
    message().dispatchEvent(new Event('input', { bubbles: true }));
    overlay.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
    await fixture.whenStable();
    expect(title().readOnly).toBe(true);
    expect(message().readOnly).toBe(true);

    const dialogs = TestbedHarnessEnvironment.documentRootLoader(fixture);
    await (await dialogs.getHarness(MatDialogHarness)).close();
    expect(document.activeElement).toBe(trigger);
    trigger.click();
    await fixture.whenStable();
    expect(title().readOnly).toBe(true);
    expect(message().readOnly).toBe(true);
    expect(title().disabled).toBe(false);
    expect(message().disabled).toBe(false);
    title().focus();
    expect(document.activeElement).toBe(title());
    overlay.querySelector('form')!.requestSubmit();
    expect(request).toHaveBeenCalledTimes(1);

    reject(new ApiError('RATE_LIMITED', 'Rate limited', 429));
    await fixture.whenStable();
    expect(title().readOnly).toBe(false);
    expect(message().readOnly).toBe(false);
    expect(title().value).toBe('Useful title');
    expect(message().value).toBe('Useful feedback message');
    expect(document.activeElement).toBe(title());
  });

  it('scrolls the focused field into the dialog content on resize without moving focus', async () => {
    const fixture = TestBed.createComponent(Feedback);
    await fixture.whenStable();
    fixture.nativeElement.querySelector('button').click();
    await fixture.whenStable();
    const overlay = TestBed.inject(OverlayContainer).getContainerElement();
    const content = overlay.querySelector('mat-dialog-content')!;
    const message = overlay.querySelector<HTMLTextAreaElement>('#feedback-message')!;
    const messageField = message.closest('mat-form-field')!;
    const label = messageField.querySelector('label')!;
    vi.spyOn(content, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 40, 260, 200));
    const fieldBounds = vi
      .spyOn(messageField, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(0, 170, 260, 100));
    const labelBounds = vi
      .spyOn(label, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(0, 164, 100, 14));

    message.focus();
    window.dispatchEvent(new Event('resize'));
    expect(content.scrollTop).toBe(30);
    expect(document.activeElement).toBe(message);

    fieldBounds.mockReturnValue(new DOMRect(0, 40, 260, 100));
    labelBounds.mockReturnValue(new DOMRect(0, 34, 100, 14));
    window.dispatchEvent(new Event('resize'));
    expect(content.scrollTop).toBe(24);
    expect(document.activeElement).toBe(message);

    const close = overlay.querySelector<HTMLButtonElement>('mat-dialog-actions button')!;
    close.focus();
    window.dispatchEvent(new Event('resize'));
    expect(content.scrollTop).toBe(24);
    expect(document.activeElement).toBe(close);
  });

  it('preserves typed values and explains uncertain delivery', async () => {
    const api = TestBed.inject(Api);
    vi.spyOn(api, 'request').mockRejectedValue(new ApiError('FEEDBACK_FAILED', 'failure', 502));
    const fixture = TestBed.createComponent(Feedback);
    fixture.detectChanges();
    const trigger = fixture.nativeElement.querySelector('button') as HTMLButtonElement;
    trigger.click();
    await fixture.whenStable();
    const el = TestBed.inject(OverlayContainer).getContainerElement();
    const title = el.querySelector<HTMLInputElement>('#feedback-title')!;
    const message = el.querySelector<HTMLTextAreaElement>('#feedback-message')!;
    title.value = 'Useful title';
    title.dispatchEvent(new Event('input'));
    message.value = 'Useful feedback message';
    message.dispatchEvent(new Event('input'));
    el.querySelector('form')!.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
    await fixture.whenStable();
    fixture.detectChanges();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Check GitHub');
    expect(title.value).toBe('Useful title');
    expect(message.value).toBe('Useful feedback message');
    const dialogs = TestbedHarnessEnvironment.documentRootLoader(fixture);
    await (await dialogs.getHarness(MatDialogHarness)).close();
    trigger.click();
    await fixture.whenStable();
    expect(el.querySelector<HTMLInputElement>('#feedback-title')?.value).toBe('Useful title');
    expect(el.querySelector<HTMLTextAreaElement>('#feedback-message')?.value).toBe(
      'Useful feedback message',
    );
  });
});
