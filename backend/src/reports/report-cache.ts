import { Inject, Injectable } from '@nestjs/common';

export const REPORT_CACHE_CONFIG = Symbol('REPORT_CACHE_CONFIG');
export interface ReportCacheConfig {
  url?: string | null;
  token?: string | null;
  environment?: string | null;
}
const MAX_BYTES = 256 * 1024;
const MAX_WIRE_BYTES = MAX_BYTES * 2 + 1024;
const DEADLINE_MS = 200;
const TTL_SECONDS = 60;

@Injectable()
export class ReportCache {
  private readonly url: string | null;
  private readonly token: string | null;
  private readonly environment: string | null;
  constructor(@Inject(REPORT_CACHE_CONFIG) config: ReportCacheConfig) {
    let url: string | null = null;
    try {
      const parsed = new URL(config.url ?? '');
      if (
        parsed.protocol === 'https:' &&
        !parsed.username &&
        !parsed.password &&
        !parsed.hash &&
        !parsed.search
      )
        url = parsed.toString();
    } catch {
      /* Unconfigured cache. */
    }
    this.url = url;
    this.token =
      typeof config.token === 'string' &&
      config.token.length > 0 &&
      !/[\r\n]/.test(config.token)
        ? config.token
        : null;
    this.environment =
      typeof config.environment === 'string' &&
      /^[a-zA-Z0-9_-]{1,64}$/.test(config.environment)
        ? config.environment
        : null;
  }
  get enabled() {
    return (
      this.url !== null && this.token !== null && this.environment !== null
    );
  }
  key(
    household: string,
    revision: string,
    kind: 'dashboard' | 'monthly',
    month: string,
  ) {
    return `finance:reports:v1:${this.environment}:${encodeURIComponent(household)}:${revision}:${kind}:${month}`;
  }
  private async command(command: string[]): Promise<unknown> {
    if (!this.url || !this.token) return undefined;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(undefined);
      }, DEADLINE_MS);
    });
    const work = async () => {
      try {
        const response = await fetch(this.url!, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(command),
          redirect: 'manual',
          signal: controller.signal,
        });
        if (!response.ok || !response.body) return undefined;
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > MAX_WIRE_BYTES) {
              await reader.cancel();
              return undefined;
            }
            chunks.push(value);
          }
        } finally {
          reader.releaseLock();
        }
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.byteLength;
        }
        const payload: unknown = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(bytes),
        );
        return typeof payload === 'object' &&
          payload !== null &&
          'result' in payload
          ? payload.result
          : undefined;
      } catch {
        return undefined;
      }
    };
    try {
      return await Promise.race([work(), timeout]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
  async get<T>(
    key: string,
    valid: (value: unknown) => value is T,
  ): Promise<{ value: T | null; available: boolean }> {
    if (!this.enabled) return { value: null, available: false };
    const raw = await this.command(['GET', key]);
    if (raw === null) return { value: null, available: true };
    if (
      typeof raw !== 'string' ||
      new TextEncoder().encode(raw).byteLength > MAX_BYTES
    )
      return { value: null, available: false };
    try {
      const value: unknown = JSON.parse(raw);
      return valid(value)
        ? { value, available: true }
        : { value: null, available: false };
    } catch {
      return { value: null, available: false };
    }
  }
  async set(key: string, value: unknown): Promise<void> {
    if (!this.enabled) return;
    try {
      const raw = JSON.stringify(value);
      if (new TextEncoder().encode(raw).byteLength <= MAX_BYTES)
        await this.command(['SET', key, raw, 'EX', String(TTL_SECONDS)]);
    } catch {
      /* A cache write never changes report availability. */
    }
  }
}
