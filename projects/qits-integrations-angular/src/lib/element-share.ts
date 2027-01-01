import { InjectionToken } from '@angular/core';

/** An active agent (or similar destination) that can receive a picked element screenshot. */
export interface QitsElementShareTarget {
  readonly id: string;
  readonly label: string;
  readonly detail?: string;
}

/** An element-only PNG screenshot (and optional frozen HTML snapshot) produced by {@link captureElementScreenshot}. */
export interface QitsElementScreenshot {
  readonly mimeType: 'image/png';
  readonly dataBase64: string;
  readonly blob: Blob;
  readonly width: number;
  readonly height: number;
  readonly tag: string;
  readonly selector: string;
  readonly url: string;
  /** Self-contained, redacted, scriptless HTML5 document wrapping the normalized frozen element. */
  readonly html?: string;
  /** Resolved opaque ancestor backdrop CSS color (fallback `#ffffff`). */
  readonly backdropColor?: string;
  /** Resolved color scheme from computed `color-scheme` or backdrop luminance. */
  readonly colorScheme?: 'light' | 'dark';
}

/** Payload passed to {@link QitsElementShareHandler.send} when the user confirms the preview. */
export interface QitsElementShareRequest {
  readonly targetId: string;
  readonly screenshot: QitsElementScreenshot;
  readonly note: string;
}

/** Optional confirmation summary returned by {@link QitsElementShareHandler.send}. */
export interface QitsElementShareResult {
  readonly summary?: string;
}

/**
 * Opt-in handler enabling the second floating element-screenshot button next to
 * `<qits-capture-button>`'s camera button. Apps provide it via {@link QITS_ELEMENT_SHARE} to let
 * a user pick a single element, inspect an element-only PNG preview, choose a target, and send it
 * without navigating away.
 */
export interface QitsElementShareHandler {
  listTargets(): Promise<readonly QitsElementShareTarget[]> | readonly QitsElementShareTarget[];
  /**
   * Optional preferred target agent ID for the preview dialog's initial selection. Receives the
   * freshly fetched active `targets` array so handlers can evaluate priority against currently
   * running agents and drop stale persisted IDs before falling back.
   */
  preferredTargetId?(targets?: readonly QitsElementShareTarget[]): string | null | undefined;
  /**
   * Optional currently saved/pinned target agent ID, or `null`/`undefined` if none is persisted.
   */
  persistedTargetId?(): string | null | undefined;
  /**
   * Optional callback to persist a chosen target agent ID, or clear persistence when passed `null`.
   */
  setPersistedTargetId?(targetId: string | null): void;
  send(request: QitsElementShareRequest): Promise<QitsElementShareResult | void>;
}

/**
 * Opt-in injection token for element-only screenshot sharing. When not provided,
 * `<qits-capture-button>` renders only the single whole-page capture button.
 */
export const QITS_ELEMENT_SHARE = new InjectionToken<QitsElementShareHandler>('QITS_ELEMENT_SHARE');
