import type { ApiErr, ApiOk } from '@resto/shared';
import type { Me, Session } from './types';

export class ApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
    public readonly details: unknown[] = [],
  ) {
    super(message);
  }
  get isNetwork() {
    return this.status === 0;
  }
}

export interface ClientOptions {
  baseUrl: string;
  deviceId: string;
  timeoutMs?: number;
  getSession: () => Session | null;
  onSession: (s: Session | null) => void;
}

/** Klien REST terpusat: timeout, envelope error, refresh token otomatis (satu kali), retry hanya untuk GET. */
export class ApiClient {
  private refreshing: Promise<boolean> | null = null;
  constructor(private readonly o: ClientOptions) {}

  get baseUrl() {
    return this.o.baseUrl;
  }
  get deviceId() {
    return this.o.deviceId;
  }
  get accessToken() {
    return this.o.getSession()?.accessToken ?? '';
  }

  private async raw<T>(method: string, path: string, body: unknown, auth: boolean): Promise<T> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.o.timeoutMs ?? 10000);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Device-Id': this.o.deviceId };
      const s = this.o.getSession();
      if (auth && s) headers.Authorization = `Bearer ${s.accessToken}`;
      let res: Response;
      try {
        res = await fetch(`${this.o.baseUrl}/api/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: ctrl.signal });
      } catch {
        throw new ApiError('NETWORK', 'Tidak dapat terhubung ke server', 0);
      }
      const json = (await res.json().catch(() => null)) as ApiOk<T> | ApiErr | null;
      if (!json) throw new ApiError('BAD_RESPONSE', 'Respons server tidak valid', res.status);
      if (!json.success) throw new ApiError(json.error.code, json.error.message, res.status, json.error.details);
      return json.data;
    } finally {
      clearTimeout(timer);
    }
  }

  private refresh(): Promise<boolean> {
    if (!this.refreshing) {
      this.refreshing = (async () => {
        const s = this.o.getSession();
        if (!s) return false;
        try {
          const n = await this.raw<Session>('POST', '/auth/refresh', { refreshToken: s.refreshToken }, false);
          this.o.onSession({ accessToken: n.accessToken, refreshToken: n.refreshToken });
          return true;
        } catch (e) {
          if (e instanceof ApiError && !e.isNetwork) this.o.onSession(null);
          return false;
        } finally {
          setTimeout(() => (this.refreshing = null), 0);
        }
      })();
    }
    return this.refreshing;
  }

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const attempts = method === 'GET' ? 2 : 1;
    let lastErr: unknown;
    for (let i = 0; i < attempts; i++) {
      try {
        try {
          return await this.raw<T>(method, path, body, true);
        } catch (e) {
          if (e instanceof ApiError && e.status === 401 && e.code === 'UNAUTHORIZED' && (await this.refresh())) {
            return await this.raw<T>(method, path, body, true);
          }
          // Perangkat dicabut admin: sesi lokal tidak berguna lagi, paksa kembali ke layar login.
          if (e instanceof ApiError && e.code === 'DEVICE_REVOKED') this.o.onSession(null);
          throw e;
        }
      } catch (e) {
        lastErr = e;
        if (!(e instanceof ApiError && e.isNetwork)) break; // retry hanya untuk kegagalan jaringan pada GET
        await new Promise((r) => setTimeout(r, 400 * (i + 1)));
      }
    }
    throw lastErr;
  }

  get = <T>(p: string) => this.request<T>('GET', p);
  post = <T>(p: string, b: unknown = {}) => this.request<T>('POST', p, b);
  put = <T>(p: string, b: unknown) => this.request<T>('PUT', p, b);
  patch = <T>(p: string, b: unknown) => this.request<T>('PATCH', p, b);

  async login(username: string, password: string, deviceName: string, deviceKind: 'POS' | 'KDS' | 'ADMIN'): Promise<Me> {
    const s = await this.raw<Session>('POST', '/auth/login', { username, password, deviceId: this.o.deviceId, deviceName, deviceKind }, false);
    this.o.onSession({ accessToken: s.accessToken, refreshToken: s.refreshToken });
    return this.get<Me>('/auth/me');
  }

  async logout() {
    const s = this.o.getSession();
    if (s) await this.raw('POST', '/auth/logout', { refreshToken: s.refreshToken }, false).catch(() => undefined);
    this.o.onSession(null);
  }
}

/** UUID v4 yang juga jalan pada konteks non-secure (http di LAN) tempat crypto.randomUUID tidak tersedia. */
export function uuid(): string {
  const c = globalThis.crypto;
  if (c && 'randomUUID' in c && typeof c.randomUUID === 'function') {
    try {
      return c.randomUUID();
    } catch {
      /* jatuh ke fallback */
    }
  }
  const b = new Uint8Array(16);
  c.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
