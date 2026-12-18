export function getDirectBackendUrl(): string {
  const configured =
    (import.meta as any).env?.VITE_BACKEND_URL?.trim() ||
    (import.meta as any).env?.VITE_API_URL?.trim() ||
    '';
  if (configured) {
    return configured.replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined') {
    const host = window.location.hostname.toLowerCase();
    if (host === 'minutly.avenor.lk' || host.endsWith('.vercel.app')) {
      return 'https://minutly.fly.dev';
    }
  }
  return '';
}

export function getSocketUrl(): string | undefined {
  const configured = (import.meta as any).env?.VITE_SOCKET_URL?.trim() || '';
  if (configured) {
    return configured.replace(/\/+$/, '');
  }
  const direct = getDirectBackendUrl();
  return direct || undefined;
}

export async function parseJsonSafe<T = any>(res: Response): Promise<T> {
  const rawText = await res.text();
  if (!rawText) {
    if (!res.ok) {
      throw new Error(`Request failed (${res.status} ${res.statusText || 'Error'})`);
    }
    return {} as T;
  }
  try {
    return JSON.parse(rawText) as T;
  } catch {
    const snippet = rawText.replace(/\s+/g, ' ').trim().slice(0, 140);
    if (!res.ok) {
      throw new Error(
        `Backend returned HTTP ${res.status} instead of JSON. Check that the backend server is running and reachable (${snippet}).`
      );
    }
    throw new Error(
      `Expected JSON from the API but received non-JSON content (${snippet}).`
    );
  }
}
