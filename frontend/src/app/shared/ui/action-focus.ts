export interface ActionFocus {
  readonly retained: boolean;
  release(): void;
}

export function captureActionFocus(document: Document, action: HTMLElement): ActionFocus | null {
  const origin = document.activeElement;
  if (!action.contains(origin)) return null;

  const lifetime = new AbortController();
  document.addEventListener(
    'focusin',
    (event) => {
      if (event.target !== origin && event.target !== document.body) lifetime.abort();
    },
    { signal: lifetime.signal },
  );
  return {
    get retained() {
      return !lifetime.signal.aborted;
    },
    release: () => lifetime.abort(),
  };
}
