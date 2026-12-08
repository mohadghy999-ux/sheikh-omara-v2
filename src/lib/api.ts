// Remove any legacy client-side stored session tokens from earlier versions
try {
  localStorage.removeItem('dar_alquran_active_token_v1');
} catch {
  // Ignore storage errors
}

let activeToken: string | null = null;
let activeImpersonationId: number | null = null;

export function setMemoryToken(token: string | null): void {
  activeToken = token;
}

export function getMemoryToken(): string | null {
  return activeToken;
}

export function setImpersonationId(id: number | null): void {
  activeImpersonationId = id;
}

export function getImpersonationId(): number | null {
  return activeImpersonationId;
}

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

const DEVICE_STORAGE_KEY = 'dar_alquran_device_profile_v1';

export interface StoredDeviceCredentials {
  deviceProfileId: string;
  deviceSecret: string;
}

export function loadStoredDeviceCredentials(): StoredDeviceCredentials | null {
  try {
    const raw = localStorage.getItem(DEVICE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredDeviceCredentials;
    if (parsed.deviceProfileId && parsed.deviceSecret) return parsed;
    return null;
  } catch {
    return null;
  }
}

export function saveStoredDeviceCredentials(creds: StoredDeviceCredentials): void {
  try {
    localStorage.setItem(DEVICE_STORAGE_KEY, JSON.stringify(creds));
  } catch {
    // Ignore storage errors
  }
}

let onUnauthorizedCallback: ((message: string) => void) | null = null;
let onMaintenanceCallback: (() => void) | null = null;

export function setUnauthorizedHandler(cb: ((message: string) => void) | null): void {
  onUnauthorizedCallback = cb;
}

export function setMaintenanceHandler(cb: (() => void) | null): void {
  onMaintenanceCallback = cb;
}

const API_BASE = ((import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_API_BASE_URL || '').replace(/\/+$/, '');

export async function apiRequest<T = unknown>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (!headers.has('X-Requested-With')) {
    headers.set('X-Requested-With', 'fetch');
  }
  const sentToken = activeToken;
  if (sentToken) {
    headers.set('Authorization', `Bearer ${sentToken}`);
  }
  if (activeImpersonationId) {
    headers.set('X-Impersonate-Session', String(activeImpersonationId));
  }

  const targetUrl = path.startsWith('http') ? path : `${API_BASE}${path}`;
  const res = await fetch(targetUrl, {
    cache: 'no-store',
    credentials: 'include',
    ...options,
    headers,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = typeof data?.error === 'string' ? data.error : 'حدث خطأ أثناء الاتصال بالخادم.';
    const code = typeof data?.code === 'string' ? data.code : undefined;

    if (res.status === 503 && code === 'MAINTENANCE_MODE' && onMaintenanceCallback) {
      onMaintenanceCallback();
    }

    const isExcluded401Path =
      path.includes('/api/auth/') ||
      path.includes('/api/student-devices/') ||
      path.endsWith('/login');
    const tokenMatchesCurrent = sentToken === activeToken;

    if (res.status === 401 && !isExcluded401Path && tokenMatchesCurrent) {
      setMemoryToken(null);
      setImpersonationId(null);
      if (onUnauthorizedCallback) {
        onUnauthorizedCallback(msg);
      }
    }
    throw new ApiError(msg, res.status, code);
  }
  return data as T;
}

export function formatArabicDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  try {
    return new Intl.DateTimeFormat('ar-EG', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function formatArabicDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  try {
    return new Intl.DateTimeFormat('ar-EG', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}
