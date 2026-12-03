import {
  afterNextRender,
  afterRenderEffect,
  Component,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  Renderer2,
  signal,
  TemplateRef,
  viewChild,
} from '@angular/core';
import {
  form,
  FormField,
  FormRoot,
  MAX_LENGTH,
  metadata,
  readonly,
  required,
  validate,
} from '@angular/forms/signals';
import { MatButton } from '@angular/material/button';
import { MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { Api, ApiError } from '../../core/api';
import { Localization } from '../../core/i18n/localization';

const screenshotTypes = ['image/png', 'image/jpeg', 'image/webp'];
const maxScreenshots = 3;
const maxScreenshotBytes = 1024 * 1024;
const screenshotLimits = 'Choose up to 3 PNG, JPEG, or WebP images, up to 1 MiB each.';

function encodeScreenshot(file: File): Promise<{ contentType: string; data: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reader.onabort = () => reject(reader.error);
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== 'string' || !result.includes(',')) {
        reject(new Error('Unable to read screenshot'));
        return;
      }
      resolve({ contentType: file.type, data: result.slice(result.indexOf(',') + 1) });
    };
    reader.readAsDataURL(file);
  });
}

function trimmedLengthError(value: string, min: number, max: number) {
  const length = value.trim().length;
  return length < min || length > max ? { kind: 'length' } : undefined;
}

@Component({
  selector: 'app-feedback',
  imports: [FormField, FormRoot, MatButton, MatDialogModule, MatFormFieldModule, MatInput],
  templateUrl: './feedback.html',
  styleUrl: './feedback.css',
})
export class Feedback {
  protected readonly i18n = inject(Localization);
  private readonly api = inject(Api);
  private readonly dialogs = inject(MatDialog);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly renderer = inject(Renderer2);
  private readonly dialog = viewChild.required<TemplateRef<unknown>>('dialog');
  private readonly content = viewChild('content', { read: ElementRef<HTMLElement> });
  private readonly trigger = viewChild.required('trigger', { read: ElementRef<HTMLButtonElement> });
  private dialogRef: MatDialogRef<unknown> | null = null;
  protected readonly error = signal('');
  protected readonly screenshots = signal<File[]>([]);
  protected readonly screenshotError = signal('');
  protected readonly screenshotLimits = screenshotLimits;
  protected readonly screenshotAccept = screenshotTypes.join(',');
  protected readonly maxScreenshots = maxScreenshots;
  protected readonly issue = signal<{ number: number; url: string } | null>(null);
  protected readonly titleLength = { min: 5, max: 100 };
  protected readonly messageLength = { min: 10, max: 2000 };
  private readonly model = signal({ title: '', message: '' });
  protected readonly feedbackForm = form(
    this.model,
    (path) => {
      readonly(path.title, { when: ({ state }) => state.submitting() });
      required(path.title);
      metadata(path.title, MAX_LENGTH, () => this.titleLength.max);
      validate(path.title, ({ value }) =>
        trimmedLengthError(value(), this.titleLength.min, this.titleLength.max),
      );
      readonly(path.message, { when: ({ state }) => state.submitting() });
      required(path.message);
      metadata(path.message, MAX_LENGTH, () => this.messageLength.max);
      validate(path.message, ({ value }) =>
        trimmedLengthError(value(), this.messageLength.min, this.messageLength.max),
      );
    },
    {
      submission: {
        action: () => this.send(),
        onInvalid: (form) => {
          this.error.set('');
          const field = form.title().invalid() ? form.title() : form.message();
          afterNextRender(() => field.focusBoundControl(), { injector: this.injector });
        },
      },
    },
  );

  constructor() {
    this.destroyRef.onDestroy(() => this.dialogRef?.close());
    afterRenderEffect({
      write: () => {
        // Material omits aria-invalid on empty required inputs, even after validation.
        for (const field of [this.feedbackForm.title(), this.feedbackForm.message()]) {
          const binding = field.formFieldBindings()[0];
          if (binding && field.value() === '') {
            this.renderer.setAttribute(
              binding.element,
              'aria-invalid',
              String(field.touched() && field.invalid()),
            );
          }
        }
      },
    });
  }

  protected open(): void {
    if (this.dialogRef) return;
    if (this.issue()) {
      this.feedbackForm().reset({ title: '', message: '' });
      this.issue.set(null);
      this.error.set('');
    }
    const trigger = this.trigger().nativeElement;
    const ref = this.dialogs.open(this.dialog(), {
      width: '480px',
      maxWidth: 'calc(100vw - 32px)',
      maxHeight: '100dvh',
      ariaModal: true,
      autoFocus: '#feedback-title',
      restoreFocus: false,
    });
    this.dialogRef = ref;
    const stopResizeListener = this.renderer.listen('window', 'resize', () =>
      this.keepFocusedControlVisible(),
    );
    ref.afterClosed().subscribe(() => {
      stopResizeListener();
      this.dialogRef = null;
      if (this.destroyRef.destroyed) return;
      const profile = trigger.closest('details');
      (profile && !profile.open ? profile.querySelector('summary') : trigger)?.focus();
    });
  }
  private keepFocusedControlVisible(): void {
    const content = this.content()?.nativeElement;
    const focused = content?.ownerDocument.activeElement;
    if (!content || !focused || !content.contains(focused)) return;

    const { top, bottom } = content.getBoundingClientRect();
    const field = focused.closest('mat-form-field');
    const bounds = (field ?? focused).getBoundingClientRect();
    const labelTop = field?.querySelector('label')?.getBoundingClientRect().top;
    const fieldTop = Math.min(bounds.top, labelTop ?? bounds.top);
    if (fieldTop < top) {
      content.scrollTop += fieldTop - top;
    } else if (bounds.bottom > bottom) {
      content.scrollTop += Math.min(bounds.bottom - bottom, fieldTop - top);
    }
  }

  protected addScreenshots(input: HTMLInputElement): void {
    const selected = Array.from(input.files ?? []);
    input.value = '';
    if (this.feedbackForm().submitting() || selected.length === 0) return;
    if (
      this.screenshots().length + selected.length > maxScreenshots ||
      selected.some(
        (file) =>
          !screenshotTypes.includes(file.type) || file.size === 0 || file.size > maxScreenshotBytes,
      )
    ) {
      this.screenshotError.set(screenshotLimits);
      return;
    }
    this.screenshotError.set('');
    this.screenshots.update((existing) => [...existing, ...selected]);
  }

  protected removeScreenshot(index: number, picker: MatButton): void {
    if (this.feedbackForm().submitting()) return;
    this.screenshots.update((existing) => existing.filter((_, position) => position !== index));
    this.screenshotError.set('');
    afterNextRender(() => picker.focus(), { injector: this.injector });
  }

  private async send(): Promise<void> {
    const { title: rawTitle, message: rawMessage } = this.model();
    const title = rawTitle.trim(),
      message = rawMessage.trim();
    this.error.set('');
    this.screenshotError.set('');
    let screenshots: Awaited<ReturnType<typeof encodeScreenshot>>[] = [];
    const files = this.screenshots();
    if (files.length) {
      try {
        screenshots = await Promise.all(files.map(encodeScreenshot));
      } catch {
        this.screenshotError.set(
          'Could not read a screenshot. Remove it or choose the file again.',
        );
        return;
      }
    }
    try {
      const result = await this.api.request<{ issueNumber: number; issueUrl: string }>(
        '/feedback',
        'POST',
        { title, message, ...(screenshots.length ? { screenshots } : {}) },
      );
      if (
        !Number.isSafeInteger(result.issueNumber) ||
        result.issueNumber <= 0 ||
        result.issueUrl !== `https://github.com/seregka23/finance-repo/issues/${result.issueNumber}`
      ) {
        this.error.set('Feedback may have been sent. Check GitHub before trying again.');
      } else {
        this.screenshots.set([]);
        this.issue.set({ number: result.issueNumber, url: result.issueUrl });
        afterNextRender(() => document.getElementById('feedback-issue-link')?.focus(), {
          injector: this.injector,
        });
      }
    } catch (e) {
      if (e instanceof ApiError && ['INVALID_SCREENSHOTS', 'PAYLOAD_TOO_LARGE'].includes(e.code)) {
        this.screenshotError.set(
          'Could not attach the screenshots. Check the file types and sizes.',
        );
        return;
      }
      if (e instanceof ApiError && e.status === 401) {
        await this.api.handleError(e);
      }
      this.error.set(
        e instanceof ApiError && e.code === 'INVALID_INPUT'
          ? 'Enter a title of 5–100 characters and a message of 10–2000 characters.'
          : e instanceof ApiError && e.code === 'RATE_LIMITED'
            ? 'Too many feedback submissions. Please wait and try again.'
            : e instanceof ApiError && e.code === 'FEEDBACK_UNAVAILABLE'
              ? 'Feedback is temporarily unavailable. Please try again later.'
              : 'Feedback may have been sent. Check GitHub before trying again.',
      );
    }
  }
}
