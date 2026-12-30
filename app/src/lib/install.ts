// Installing the app to a phone's home screen or a computer's dock, and the
// service worker that lets the installed app open without a connection.
import { useSyncExternalStore } from 'react';

/** Chrome's "this site can be installed" event; it carries the prompt to show later. */
interface InstallEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export type InstallState =
  /** Already running as an installed app. */
  | 'installed'
  /** The browser can show its install prompt. */
  | 'ready'
  /** iPhone and iPad: only by hand, from the Share menu. */
  | 'manual'
  /** Nothing to offer in this browser. */
  | 'none';

let offer: InstallEvent | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

const standalone = () => window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
// iPadOS calls itself a Mac; a Mac with a touch screen is an iPad.
const apple = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

function state(): InstallState {
  if (standalone()) return 'installed';
  if (offer) return 'ready';
  return apple() ? 'manual' : 'none';
}

/** Starts listening for the install offer and registers the service worker. Call once at startup. */
export function setUpInstall(): void {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // keep the browser's own banner away; Settings offers it instead
    offer = e as InstallEvent;
    changed();
  });
  window.addEventListener('appinstalled', () => {
    offer = null;
    changed();
  });
  window.matchMedia('(display-mode: standalone)').addEventListener?.('change', changed);
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    window.addEventListener('load', () => void navigator.serviceWorker.register('/sw.js').catch(() => {}));
  }
  keepToVisibleHeight();
}

/** Shows the browser's install prompt. */
export async function install(): Promise<void> {
  const event = offer;
  if (!event) return;
  await event.prompt();
  await event.userChoice.catch(() => null);
  offer = null; // a prompt can be shown once
  changed();
}

export function useInstallState(): InstallState {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, state, () => 'none' as InstallState);
}

/**
 * On a phone the on-screen keyboard covers the bottom of the page without
 * making the page shorter, which would hide the message box behind it. This
 * keeps the app as tall as what is actually visible.
 */
function keepToVisibleHeight(): void {
  const view = window.visualViewport;
  if (!view || !window.matchMedia('(pointer: coarse)').matches) return;
  const fit = () => {
    // Only while something covers part of the page; otherwise the stylesheet's own height is right.
    const covered = window.innerHeight - view.height > 80;
    if (covered) {
      document.documentElement.style.setProperty('--app-height', `${Math.round(view.height)}px`);
      window.scrollTo(0, 0); // the browser scrolled the page up to show the field; the app now fits instead
    } else {
      document.documentElement.style.removeProperty('--app-height');
    }
  };
  view.addEventListener('resize', fit);
  view.addEventListener('scroll', () => { if (document.documentElement.style.getPropertyValue('--app-height')) window.scrollTo(0, 0); });
}
