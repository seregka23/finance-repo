import type { Renderer2 } from '@angular/core';

export interface ActionFocus {
  readonly retained: boolean;
  release(): void;
}

export function captureActionFocus(
  document: Document,
  renderer: Renderer2,
  action: HTMLElement,
): ActionFocus | null {
  const origin = document.activeElement;
  if (!action.contains(origin)) return null;

  let unlisten: (() => void) | null = renderer.listen(document, 'focusin', (event: FocusEvent) => {
    if (event.target !== origin && event.target !== document.body) release();
  });

  function release(): void {
    unlisten?.();
    unlisten = null;
  }

  return {
    get retained() {
      return unlisten !== null;
    },
    release,
  };
}
