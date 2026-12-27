// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';

const signInAgain = vi.fn();
vi.mock('$lib/auth/returnTo', () => ({ signInAgain }));

const json = (status: number, body: unknown) =>
	new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** Taiga as it behaves: one good access token, each refresh token accepted once. */
function taiga(good: { access: string; refresh: string }) {
	const refreshes: string[] = [];
	const fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => {
		if (url.endsWith('/auth/refresh')) {
			const { refresh } = JSON.parse(init.body as string);
			refreshes.push(refresh);
			if (refresh !== good.refresh) return json(401, { detail: 'Token is denylisted' });
			good.access += '+';
			good.refresh += '+';
			return json(200, { auth_token: good.access, refresh: good.refresh });
		}
		const sent = (init.headers as Record<string, string>)['Authorization'];
		return sent === `Bearer ${good.access}` ? json(200, { ok: true }) : json(401, { detail: 'expired' });
	});
	vi.stubGlobal('fetch', fetchMock);
	return { good, refreshes };
}

/** A tab: its own copy of the client over the shared localStorage. */
async function openTab() {
	vi.resetModules();
	return (await import('$lib/api/client')).api;
}

describe('staying signed in', () => {
	beforeEach(() => {
		localStorage.clear();
		signInAgain.mockClear();
		window.history.replaceState(null, '', '/p/team/board?story=52');
		localStorage.setItem('taiga_token', 'old');
		localStorage.setItem('taiga_refresh_token', 'r');
	});

	it('keeps the replaced refresh token, so the next expiry refreshes too', async () => {
		const { good, refreshes } = taiga({ access: 'a', refresh: 'r' });
		const api = await openTab();
		await expect(api.get('/projects')).resolves.toEqual({ ok: true });
		good.access = 'next-day';
		await expect(api.get('/projects')).resolves.toEqual({ ok: true });
		expect(refreshes).toEqual(['r', 'r+']);
		expect(signInAgain).not.toHaveBeenCalled();
	});

	it('a second open tab uses the token the first tab got', async () => {
		const { refreshes } = taiga({ access: 'a', refresh: 'r' });
		const first = await openTab();
		const second = await openTab();
		await first.get('/projects');
		await expect(second.get('/projects')).resolves.toEqual({ ok: true });
		expect(refreshes).toEqual(['r']);
		expect(signInAgain).not.toHaveBeenCalled();
	});

	it('several requests refused at once refresh once', async () => {
		const { refreshes } = taiga({ access: 'a', refresh: 'r' });
		const api = await openTab();
		await Promise.all([api.get('/a'), api.get('/b'), api.get('/c')]);
		expect(refreshes).toEqual(['r']);
	});

	it('when the session is over, starts sign-in once, with the page asked for', async () => {
		taiga({ access: 'a', refresh: 'other' });
		const api = await openTab();
		const results = await Promise.allSettled([api.get('/a'), api.get('/b'), api.get('/c')]);
		expect(results.every((r) => r.status === 'rejected')).toBe(true);
		expect(signInAgain).toHaveBeenCalledTimes(1);
		expect(signInAgain).toHaveBeenCalledWith('/p/team/board?story=52', '/login');
	});

	it('signed out in another tab: goes to sign in on the next request', async () => {
		taiga({ access: 'old', refresh: 'r' });
		const api = await openTab();
		localStorage.clear();
		await expect(api.get('/projects')).rejects.toThrow();
		expect(signInAgain).toHaveBeenCalledTimes(1);
	});

	it('does not sign out when Taiga cannot be reached', async () => {
		for (const refreshAnswer of [() => Promise.reject(new TypeError('network')), async () => json(502, {})]) {
			vi.stubGlobal(
				'fetch',
				vi.fn(async (url: string) =>
					url.endsWith('/auth/refresh') ? refreshAnswer() : json(401, { detail: 'expired' })
				)
			);
			const api = await openTab();
			await expect(api.get('/projects')).rejects.toThrow();
			expect(localStorage.getItem('taiga_refresh_token')).toBe('r');
			expect(signInAgain).not.toHaveBeenCalled();
		}
	});
});
