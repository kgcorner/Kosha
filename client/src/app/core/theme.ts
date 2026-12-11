import { DOCUMENT } from '@angular/common';
import { Injectable, computed, inject, signal } from '@angular/core';

/** localStorage key holding an explicit theme choice ("light" | "dark"). */
export const THEME_STORAGE_KEY = 'kosha.theme';

export type Theme = 'light' | 'dark';

/**
 * Light/dark theme. Follows the system setting until the user picks one, then
 * remembers the pick. Applies it as `<html data-theme="…">`, which switches the
 * token set in styles.scss. index.html runs the same logic inline before the
 * app loads, so a dark page never flashes white.
 */
@Injectable({ providedIn: 'root' })
export class ThemeService {
  private readonly document = inject(DOCUMENT);
  private readonly media =
    this.document.defaultView?.matchMedia?.('(prefers-color-scheme: dark)') ?? null;

  /** The user's saved choice; `null` means "follow the system". */
  private readonly saved = signal<Theme | null>(readSaved());
  private readonly systemDark = signal(this.media?.matches ?? false);

  readonly theme = computed<Theme>(() => this.saved() ?? (this.systemDark() ? 'dark' : 'light'));

  constructor() {
    this.media?.addEventListener?.('change', (event) => {
      this.systemDark.set(event.matches);
      this.apply();
    });
    this.apply();
  }

  toggle(): void {
    this.set(this.theme() === 'dark' ? 'light' : 'dark');
  }

  set(theme: Theme): void {
    this.saved.set(theme);
    try {
      globalThis.localStorage?.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Storage may be unavailable (private mode); the choice still applies now.
    }
    this.apply();
  }

  private apply(): void {
    this.document.documentElement.setAttribute('data-theme', this.theme());
  }
}

function readSaved(): Theme | null {
  try {
    const value = globalThis.localStorage?.getItem(THEME_STORAGE_KEY);
    return value === 'light' || value === 'dark' ? value : null;
  } catch {
    return null;
  }
}
