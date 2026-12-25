// Preserve the deep-linked URL across a login round-trip.
//
// The auth guard saves the visitor's original path (e.g. /p/<slug>/board?story=42)
// before bouncing to /login; every login success path consumes it and sends the
// user back there. sessionStorage survives the server-side LinkedTrust OIDC hop
// (${API}/auth/linkedtrust/redirect -> IdP -> /oauth/callback) because the whole
// round trip stays in the same tab, and it never leaks across tabs or sessions.

const KEY = 'marten_return_to';

// Auth-flow pages must never be a return target (redirect loop).
const AUTH_ROUTES = /^\/(login|oauth|auth)(\/|\?|#|$)/;

/**
 * Accept only same-app absolute paths. Rejects full URLs, protocol-relative
 * paths (//host, /\host) and auth-flow routes — so a tampered stored value can
 * never become an open redirect.
 */
export function sanitizeReturnTo(raw: string | null | undefined): string | null {
	if (!raw) return null;
	if (!raw.startsWith('/')) return null;
	if (raw[1] === '/' || raw[1] === '\\') return null;
	if (AUTH_ROUTES.test(raw)) return null;
	return raw;
}

/** Save the path (pathname + search) to return to after login. */
export function saveReturnTo(path: string): void {
	if (typeof sessionStorage === 'undefined') return;
	const clean = sanitizeReturnTo(path);
	if (clean && clean !== '/') {
		sessionStorage.setItem(KEY, clean);
	}
}

/** Read, clear and validate the saved return path (single use). */
export function consumeReturnTo(): string | null {
	if (typeof sessionStorage === 'undefined') return null;
	const raw = sessionStorage.getItem(KEY);
	sessionStorage.removeItem(KEY);
	return sanitizeReturnTo(raw);
}

// ── Stay signed in ──────────────────────────────────────────────────────────
// Taiga's own tokens expire (access 24h, refresh 8 days). The LinkedTrust IdP
// keeps a 30-day sliding session, so someone who signed in with LinkedTrust can
// get fresh Taiga tokens without seeing a login page: send them back through
// the IdP, which answers at once while its session is alive.

const SSO_USER_KEY = 'marten_linkedtrust_user';
const SILENT_AT_KEY = 'marten_silent_signin_at';
const SILENT_RETRY_MS = 30_000;

/** Mark that this browser signs in with LinkedTrust. */
export function rememberLinkedTrustUser(): void {
	if (typeof localStorage === 'undefined') return;
	localStorage.setItem(SSO_USER_KEY, '1');
}

/** Forget it (explicit sign-out), so sign-out is not undone by a silent sign-in. */
export function forgetLinkedTrustUser(): void {
	if (typeof localStorage === 'undefined') return;
	localStorage.removeItem(SSO_USER_KEY);
}

/** URL that starts LinkedTrust sign-in (taiga-back 302s to the IdP). */
export function linkedTrustSignInUrl(): string {
	const apiBase = import.meta.env.VITE_API_URL || '/api/v1';
	return `${apiBase}/auth/linkedtrust/redirect`;
}

/**
 * Signed out or tokens expired: save where the person is, then either go
 * straight back through LinkedTrust (if they use it, and we have not just tried)
 * or to the login page. `loginPath` is the app's /login, with its base.
 */
export function signInAgain(
	currentPath: string,
	loginPath: string,
	go: (url: string) => void = (url) => {
		window.location.href = url;
	}
): void {
	if (typeof window === 'undefined') return;
	saveReturnTo(currentPath);
	const usesLinkedTrust = localStorage.getItem(SSO_USER_KEY) === '1';
	const last = Number(sessionStorage.getItem(SILENT_AT_KEY) || 0);
	if (usesLinkedTrust && Date.now() - last > SILENT_RETRY_MS) {
		sessionStorage.setItem(SILENT_AT_KEY, String(Date.now()));
		go(linkedTrustSignInUrl());
		return;
	}
	go(loginPath);
}
