import type { Session } from './types';

const SESSION = 'parley.session';
const MODEL = 'parley.model';
const SIDEBAR = 'parley.sidebar';

export const defaultServer = (): string => (import.meta.env.VITE_GATEWAY_URL || window.location.origin).replace(/\/+$/, '');

export function loadSession(): Session | null {
  try {
    const value = JSON.parse(localStorage.getItem(SESSION) ?? 'null');
    return typeof value?.server === 'string' && typeof value?.key === 'string' ? value : null;
  } catch {
    return null;
  }
}
export const saveSession = (session: Session | null): void =>
  session ? localStorage.setItem(SESSION, JSON.stringify(session)) : localStorage.removeItem(SESSION);

export const lastModel = (): string => localStorage.getItem(MODEL) ?? '';
export const rememberModel = (id: string): void => localStorage.setItem(MODEL, id);

export const sidebarOpen = (): boolean => localStorage.getItem(SIDEBAR) !== 'closed';
export const rememberSidebar = (open: boolean): void => localStorage.setItem(SIDEBAR, open ? 'open' : 'closed');
