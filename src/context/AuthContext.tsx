import {
  createContext, useContext, useState, useEffect, useCallback, useRef,
  type ReactNode,
} from 'react';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface AuthUser {
  role:         'student' | 'professor';
  name:         string;
  school:       string;
  email:        string;
  entryNumber?: string;     // student only
  professorId?: string;     // professor only
  roles?:       string[];   // professor only — e.g. ['HOD']
  permissions?: string[];   // professor only — e.g. ['ASSIGN_INTERNSHIP_COORDINATOR']
  sessionYear?: string;     // professor only — session year for coordinator assignments
  roleSessionYears?: Record<string, string[]>;
}

interface AuthState {
  user:    AuthUser | null;
  loading: boolean;           // true while /api/auth/me is in-flight at startup
  sessionExpired: boolean;    // true after an /api/ call returned 401 while signed in
}

interface AuthContextValue extends AuthState {
  loginStudent:   (identifier: string, password: string) => Promise<AuthUser>;
  loginProfessor: (identifier: string, password: string) => Promise<AuthUser>;
  logout:         () => Promise<void>;
  clearSessionExpired: () => void;
}

// ─── Context ──────────────────────────────────────────────────────────────────

const AuthContext = createContext<AuthContextValue | null>(null);

// Auth endpoints whose 401 means bad credentials / no session, not an expired session.
const AUTH_401_EXEMPT = ['/api/auth/me', '/api/auth/student', '/api/auth/professor', '/api/auth/logout'];

function requestPath(input: RequestInfo | URL): string {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  try {
    return new URL(raw, window.location.origin).pathname;
  } catch {
    return raw;
  }
}

// ─── Provider ─────────────────────────────────────────────────────────────────

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser]       = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionExpired, setSessionExpired] = useState(false);
  const userRef = useRef<AuthUser | null>(null);
  userRef.current = user;

  // Detect an expired session: any /api/ call returning 401 while signed in clears the user.
  useEffect(() => {
    const originalFetch = window.fetch;
    window.fetch = async (...args: Parameters<typeof fetch>) => {
      const res = await originalFetch.apply(window, args);
      if (res.status === 401 && userRef.current) {
        const path = requestPath(args[0]);
        if (path.startsWith('/api/') && !AUTH_401_EXEMPT.includes(path)) {
          userRef.current = null;
          setUser(null);
          setSessionExpired(true);
        }
      }
      return res;
    };
    return () => { window.fetch = originalFetch; };
  }, []);

  // On mount — restore session from HttpOnly cookie via /api/auth/me
  useEffect(() => {
    fetch('/api/auth/me', { credentials: 'include' })
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        if (data?.user) setUser(data.user as AuthUser);
      })
      .catch(() => {/* no session — stay logged out */})
      .finally(() => setLoading(false));
  }, []);

  // ── Generic login helper ──────────────────────────────────────────────────
  async function callLogin(endpoint: string, identifier: string, password: string): Promise<AuthUser> {
    const res = await fetch(endpoint, {
      method:      'POST',
      credentials: 'include',
      headers:     { 'Content-Type': 'application/json' },
      body:        JSON.stringify({ identifier, password }),
    });

    // Safely parse JSON — server may return an empty body or HTML on unexpected errors
    let data: Record<string, unknown> = {};
    try {
      const text = await res.text();
      if (text) data = JSON.parse(text);
    } catch {
      // Body was not valid JSON — fall through to the !res.ok handler below
    }

    if (!res.ok) {
      // Surface field-level or generic error from server
      const message = (data.error as string) ?? `Server error (${res.status}). Please try again.`;
      const err = new Error(message) as Error & { field?: string };
      err.field = data.field as string | undefined;
      throw err;
    }

    const loggedIn = data.user as AuthUser;
    setUser(loggedIn);
    setSessionExpired(false);
    return loggedIn;
  }

  const loginStudent   = useCallback((id: string, pw: string) => callLogin('/api/auth/student',   id, pw), []);
  const loginProfessor = useCallback((id: string, pw: string) => callLogin('/api/auth/professor', id, pw), []);

  const logout = useCallback(async () => {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
    setUser(null);
  }, []);

  const clearSessionExpired = useCallback(() => setSessionExpired(false), []);

  return (
    <AuthContext.Provider value={{ user, loading, sessionExpired, loginStudent, loginProfessor, logout, clearSessionExpired }}>
      {children}
    </AuthContext.Provider>
  );
}

// ─── Hook ─────────────────────────────────────────────────────────────────────

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
