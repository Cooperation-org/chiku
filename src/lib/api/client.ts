// Taiga API client with auth handling and automatic token refresh

// Use env variable in production, proxy in dev
import { signInAgain } from '$lib/auth/returnTo';

const API_BASE = import.meta.env.VITE_API_URL || '/api/v1';

/**
 * A non-2xx response, carrying the parsed body so callers can react to a
 * specific error (e.g. Taiga's optimistic-concurrency `version` rejection)
 * without matching on the message text.
 */
export class ApiError extends Error {
	readonly status: number;
	readonly body: Record<string, unknown>;

	constructor(status: number, message: string, body: Record<string, unknown>) {
		super(`[${status}] ${message}`);
		this.name = 'ApiError';
		this.status = status;
		this.body = body;
	}
}

interface RequestOptions extends RequestInit {
	params?: Record<string, string | number | boolean | undefined>;
	_isRetry?: boolean;
}

type RefreshResult = 'refreshed' | 'expired' | 'unreachable';

class TaigaClient {
	private token: string | null = null;
	private refreshToken: string | null = null;
	private refreshPromise: Promise<RefreshResult> | null = null;
	/** True once this page is on its way to sign-in. */
	private leaving = false;
	/** The app's login page, with the base path it is served under (set by the layout). */
	loginPath = '/login';

	constructor() {
		if (typeof window !== 'undefined') {
			this.token = localStorage.getItem('taiga_token');
			this.refreshToken = localStorage.getItem('taiga_refresh_token');
			// Back button to a page kept in memory: it may need to sign in again.
			window.addEventListener('pageshow', (event) => {
				if (event.persisted) this.leaving = false;
			});
		}
	}

	setToken(token: string) {
		this.token = token;
		if (typeof window !== 'undefined') {
			localStorage.setItem('taiga_token', token);
		}
	}

	setRefreshToken(refreshToken: string) {
		this.refreshToken = refreshToken;
		if (typeof window !== 'undefined') {
			localStorage.setItem('taiga_refresh_token', refreshToken);
		}
	}

	clearToken() {
		this.token = null;
		this.refreshToken = null;
		if (typeof window !== 'undefined') {
			localStorage.removeItem('taiga_token');
			localStorage.removeItem('taiga_refresh_token');
		}
	}

	/** Take up tokens another tab has saved since this one last looked. */
	private readStoredTokens() {
		if (typeof window === 'undefined') return;
		this.token = localStorage.getItem('taiga_token');
		this.refreshToken = localStorage.getItem('taiga_refresh_token');
	}

	/**
	 * Get a new access token after `sent` was refused.
	 * Taiga accepts each refresh token once, so tabs take turns: a tab that finds
	 * the stored token already replaced uses that one.
	 *  - 'refreshed': retry the request
	 *  - 'expired': Taiga refused the refresh token; the person must sign in
	 *  - 'unreachable': no answer from Taiga; the tokens are kept
	 */
	private refresh(sent: string): Promise<RefreshResult> {
		if (!this.refreshPromise) {
			const run = () => this.refreshInTurn(sent);
			const turn =
				typeof navigator !== 'undefined' && navigator.locks
					? navigator.locks.request('taiga_token_refresh', run)
					: run();
			this.refreshPromise = Promise.resolve(turn).finally(() => {
				this.refreshPromise = null;
			});
		}
		return this.refreshPromise;
	}

	private async refreshInTurn(sent: string): Promise<RefreshResult> {
		this.readStoredTokens();
		if (this.token && this.token !== sent) return 'refreshed';
		if (!this.refreshToken) return 'expired';

		let response: Response;
		try {
			response = await fetch(`${API_BASE}/auth/refresh`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ refresh: this.refreshToken })
			});
		} catch {
			return 'unreachable';
		}
		if (response.status === 400 || response.status === 401 || response.status === 403) {
			return 'expired';
		}
		const data = response.ok ? await response.json().catch(() => null) : null;
		if (!data?.auth_token) return 'unreachable';

		this.setToken(data.auth_token);
		// Taiga replaces the refresh token each time; keep the new one.
		if (data.refresh) this.setRefreshToken(data.refresh);
		return 'refreshed';
	}

	/** The session is over: sign in again, once per page, and come back here. */
	private leaveToSignIn() {
		if (typeof window === 'undefined' || this.leaving) return;
		this.leaving = true;
		this.clearToken();
		localStorage.removeItem('taiga_user');
		signInAgain(window.location.pathname + window.location.search, this.loginPath);
	}

	private async request<T>(endpoint: string, options: RequestOptions = {}): Promise<T> {
		const { params, _isRetry, ...fetchOptions } = options;

		// The public demo build answers from sample data and never calls a server.
		if (import.meta.env.VITE_DEMO === '1') {
			const { demoGet, READ_ONLY } = await import('$lib/demo/server');
			if ((fetchOptions.method || 'GET') !== 'GET') {
				throw new ApiError(403, READ_ONLY, { detail: READ_ONLY });
			}
			const body = demoGet(endpoint, params);
			if (body === undefined) throw new ApiError(404, 'Not found', { detail: 'Not found' });
			return structuredClone(body) as T;
		}

		let url = `${API_BASE}${endpoint}`;
		if (params) {
			const searchParams = new URLSearchParams();
			Object.entries(params).forEach(([key, value]) => {
				if (value !== undefined) {
					searchParams.append(key, String(value));
				}
			});
			const queryString = searchParams.toString();
			if (queryString) {
				url += `?${queryString}`;
			}
		}

		// FormData sets its own multipart Content-Type (with boundary) — never override it.
		const isFormData =
			typeof FormData !== 'undefined' && fetchOptions.body instanceof FormData;

		const headers: HeadersInit = {
			...(isFormData ? {} : { 'Content-Type': 'application/json' }),
			...(options.headers || {})
		};

		const before = this.token;
		this.readStoredTokens();
		const sent = this.token;
		if (sent) {
			(headers as Record<string, string>)['Authorization'] = `Bearer ${sent}`;
		}

		const response = await fetch(url, {
			...fetchOptions,
			headers
		});

		// Handle 401 on a signed-in request: refresh and retry once; if the
		// session is gone, sign in again and come back to this same page.
		if (response.status === 401 && !_isRetry && sent) {
			const result = await this.refresh(sent);
			if (result === 'refreshed') {
				return this.request<T>(endpoint, { ...options, _isRetry: true });
			}
			if (result === 'expired') this.leaveToSignIn();
		} else if (response.status === 401 && before && !sent) {
			// Signed out in another tab.
			this.leaveToSignIn();
		}

		if (!response.ok) {
			const error = await response.json().catch(() => ({ detail: 'Request failed' }));
			let message: string;
			if (error.detail) {
				message = error.detail;
			} else if (error._error_message) {
				message = error._error_message;
			} else if (error.error) {
				message = error.error;
			} else {
				// Field-level validation errors. Taiga sends the message either as a list
				// ({"description": ["This field is required."]}) or as a bare string
				// ({"version": "The version parameter is not valid"}) — read both, or the
				// user is shown raw JSON.
				const fieldErrors = Object.entries(error)
					.filter(([, v]) => Array.isArray(v) || typeof v === 'string')
					.map(([field, msgs]) => `${field}: ${Array.isArray(msgs) ? msgs.join(', ') : msgs}`)
					.join('; ');
				message = fieldErrors || JSON.stringify(error) || `HTTP ${response.status}`;
			}
			throw new ApiError(response.status, message, error);
		}

		if (response.status === 204) {
			return undefined as T;
		}

		// Handle empty responses
		const text = await response.text();
		if (!text) {
			return undefined as T;
		}

		return JSON.parse(text);
	}

	get<T>(endpoint: string, params?: Record<string, string | number | boolean | undefined>) {
		return this.request<T>(endpoint, { method: 'GET', params });
	}

	post<T>(endpoint: string, data?: unknown) {
		return this.request<T>(endpoint, {
			method: 'POST',
			body: data ? JSON.stringify(data) : undefined
		});
	}

	/** Multipart POST (file uploads). Goes through the same auth/refresh/error path as post(). */
	postForm<T>(endpoint: string, form: FormData) {
		return this.request<T>(endpoint, { method: 'POST', body: form });
	}

	/** Fetch a URL as a blob with the auth header attached (Taiga media may be access-controlled). */
	async getBlob(url: string): Promise<Blob> {
		if (import.meta.env.VITE_DEMO === '1') throw new Error('Not available in the demo');
		const headers: Record<string, string> = {};
		if (this.token) headers['Authorization'] = `Bearer ${this.token}`;
		const response = await fetch(url, { headers });
		if (!response.ok) throw new Error(`[${response.status}] Could not fetch file`);
		return response.blob();
	}

	patch<T>(endpoint: string, data: unknown) {
		return this.request<T>(endpoint, {
			method: 'PATCH',
			body: JSON.stringify(data)
		});
	}

	put<T>(endpoint: string, data: unknown) {
		return this.request<T>(endpoint, {
			method: 'PUT',
			body: JSON.stringify(data)
		});
	}

	delete<T>(endpoint: string) {
		return this.request<T>(endpoint, { method: 'DELETE' });
	}
}

export const api = new TaigaClient();
export default api;
