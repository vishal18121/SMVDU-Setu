import { useSyncExternalStore } from 'react';

/**
 * Central theme state. The <html data-theme="dark"> attribute switches every design token in index.css.
 * The inline script in index.html applies the saved or system theme before first paint; this module keeps it in sync.
 */
export type Theme = 'light' | 'dark';
const KEY = 'smvdu-theme';
const listeners = new Set<() => void>();
const media = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

function savedTheme(): Theme | null {
  try { const v = localStorage.getItem(KEY); return v === 'dark' || v === 'light' ? v : null; } catch { return null; }
}
function apply(theme: Theme) {
  const root = document.documentElement;
  if (theme === 'dark') root.setAttribute('data-theme', 'dark'); else root.removeAttribute('data-theme');
  listeners.forEach(l => l());
}
export function currentTheme(): Theme {
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
}
export function setTheme(theme: Theme) {
  try { localStorage.setItem(KEY, theme); } catch { /* not persisted */ }
  apply(theme);
}
function subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }

if (typeof window !== 'undefined') {
  // Follow the system setting only while the user has not chosen explicitly.
  media?.addEventListener?.('change', e => { if (!savedTheme()) apply(e.matches ? 'dark' : 'light'); });
  // Keep other tabs in step.
  window.addEventListener('storage', e => { if (e.key === KEY) apply(savedTheme() ?? (media?.matches ? 'dark' : 'light')); });
}

export function useTheme(): [Theme, (t: Theme) => void] {
  const theme = useSyncExternalStore(subscribe, currentTheme, () => 'light' as Theme);
  return [theme, setTheme];
}