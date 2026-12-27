import { computed, Injectable, signal, type Signal } from '@angular/core';
import type { QitsOperationIdentity } from './operation';

/** A read on show whose latest reload failed: the page still shows its older answer. */
export interface QitsStaleRead {
  readonly operation: QitsOperationIdentity;
  /** Why the reload failed: usually a `QitsApiError`, else what the call threw. */
  readonly error: unknown;
  /** When the answer on show was read. */
  readonly readAt: Date | undefined;
  /** Whether it is being read again right now. */
  readonly reloading: boolean;
  /** Reads it again. */
  reload(): void;
}

/** What a `qitsResource` reports about itself; null while it shows nothing out of date. */
export type StaleSource = () => QitsStaleRead | null;

/**
 * Every live `qitsResource` that shows an older answer because its latest reload failed, so an app
 * can say so in one place instead of on each page (ticket qits-5567):
 *
 * ```ts
 * protected readonly stale = inject(QitsStaleReads).all; // in the app's shell
 * ```
 *
 * A read made with `showsReloadError: true` is left out: its page says it. So is one that went idle
 * or that failed for good (`error()` says that), and one whose injector is destroyed.
 */
@Injectable({ providedIn: 'root' })
export class QitsStaleReads {
  // Only failed reads are held. A resource must not write a signal while it is made: that may
  // happen in a template or a computed, where Angular refuses it.
  private readonly failed = signal<readonly StaleSource[]>([]);

  /** The reads out of date now, in the order they failed. */
  readonly all: Signal<readonly QitsStaleRead[]> = computed(() =>
    this.failed().flatMap((source) => source() ?? []),
  );

  /** Reads all of them again. */
  reload(): void {
    for (const read of this.all()) read.reload();
  }

  /** @internal */
  add(source: StaleSource): void {
    this.failed.update((held) => (held.includes(source) ? held : [...held, source]));
  }

  /** @internal */
  remove(source: StaleSource): void {
    this.failed.update((held) => (held.includes(source) ? held.filter((s) => s !== source) : held));
  }
}
