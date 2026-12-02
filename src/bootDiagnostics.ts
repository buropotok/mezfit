export type BootStage =
  | 'theme-request-start'
  | 'theme-request-success'
  | 'theme-request-http-error'
  | 'theme-request-error'
  | 'theme-request-timeout'
  | 'theme-applied';

export interface BootDetails {
  timeoutMs?: number;
  httpStatus?: number;
  reason?: string;
  errorName?: string;
}

interface BootRuntime {
  mark(stage: string, details?: BootDetails): void;
  finish(): void;
  getLaunchStartParam?(): string | null;
  telegramSdkReady?: Promise<void>;
  pauseWatchdog?(): void;
  resumeWatchdog?(): void;
}

export function getBootRuntime(): BootRuntime | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as Window & { __MEZFIT_BOOT__?: BootRuntime }).__MEZFIT_BOOT__;
}

export function getCapturedTelegramLaunchStartParam(): string | null {
  return getBootRuntime()?.getLaunchStartParam?.() ?? null;
}

/** Wait only when the HTML entry detected a real Telegram Mini App launch. */
export function waitForTelegramSdk(): Promise<void> {
  return getBootRuntime()?.telegramSdkReady ?? Promise.resolve();
}

export function errorName(error: unknown): string {
  return error instanceof Error && error.name ? error.name.slice(0, 64) : 'UnknownError';
}

export function markBoot(stage: BootStage, details?: BootDetails): void {
  getBootRuntime()?.mark(stage, details);
}

export function finishBoot(): void {
  getBootRuntime()?.finish();
}

export class BootTimeoutError extends Error {
  constructor(
    readonly stage: BootStage,
    readonly timeoutMs: number,
  ) {
    super(`Startup step timed out after ${timeoutMs} ms`);
    this.name = 'BootTimeoutError';
  }
}

export function withBootTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutStage: BootStage,
  onTimeout?: () => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        onTimeout?.();
      } catch {
        // Cancellation is best-effort; the timeout result remains authoritative.
      }
      markBoot(timeoutStage, { timeoutMs });
      reject(new BootTimeoutError(timeoutStage, timeoutMs));
    }, timeoutMs);

    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
