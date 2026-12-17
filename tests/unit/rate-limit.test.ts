import { beforeEach, describe, expect, it, vi } from 'vitest';

beforeEach(() => {
	// Each test gets a fresh module state (fresh in-memory Map + re-evaluated
	// Blobs getStore lookup) via re-import.
	vi.resetModules();
	vi.unstubAllEnvs();
	// Without a configured salt the module generates a random per-process one on
	// each import — pin it so hashed keys stay stable across re-imports.
	vi.stubEnv('RATE_LIMIT_SALT', 'test-salt');
});

// --- helpers ---

function makeBlobMap() {
	const map = new Map<string, unknown>();
	return {
		map,
		store: {
			get: vi.fn(async (key: string, _opts?: unknown) => map.get(key) ?? null),
			setJSON: vi.fn(async (key: string, value: unknown) => {
				map.set(key, value);
			}),
		},
	};
}

/**
 * Mocks @netlify/blobs so the rate-limit module picks up the in-memory fake
 * store instead of attempting to talk to Netlify. Must be called before
 * importing the module under test.
 */
function mockBlobsAvailable(store: unknown) {
	vi.doMock('@netlify/blobs', () => ({
		getStore: vi.fn(() => store),
	}));
}

function mockBlobsUnavailable() {
	vi.doMock('@netlify/blobs', () => ({
		getStore: vi.fn(() => {
			throw new Error('MissingBlobsEnvironmentError');
		}),
	}));
}

// --- Blobs-backed path (primary) ---

describe('checkRateLimit (Netlify Blobs)', () => {
	it('allows the first 3 requests in a window', async () => {
		const { store } = makeBlobMap();
		mockBlobsAvailable(store);
		const { checkRateLimit } = await import('@/lib/rate-limit');

		const r1 = await checkRateLimit('1.2.3.4');
		const r2 = await checkRateLimit('1.2.3.4');
		const r3 = await checkRateLimit('1.2.3.4');

		expect(r1.success).toBe(true);
		expect(r2.success).toBe(true);
		expect(r3.success).toBe(true);
	});

	it('reports decreasing remaining counts within the window', async () => {
		const { store } = makeBlobMap();
		mockBlobsAvailable(store);
		const { checkRateLimit } = await import('@/lib/rate-limit');

		const r1 = await checkRateLimit('remaining-test');
		const r2 = await checkRateLimit('remaining-test');
		const r3 = await checkRateLimit('remaining-test');

		expect(r1.remaining).toBe(2);
		expect(r2.remaining).toBe(1);
		expect(r3.remaining).toBe(0);
	});

	it('blocks the 4th request in a window', async () => {
		const { store } = makeBlobMap();
		mockBlobsAvailable(store);
		const { checkRateLimit } = await import('@/lib/rate-limit');

		await checkRateLimit('5.6.7.8');
		await checkRateLimit('5.6.7.8');
		await checkRateLimit('5.6.7.8');
		const r4 = await checkRateLimit('5.6.7.8');

		expect(r4.success).toBe(false);
		expect(r4.remaining).toBe(0);
	});

	it('isolates by IP', async () => {
		const { store } = makeBlobMap();
		mockBlobsAvailable(store);
		const { checkRateLimit } = await import('@/lib/rate-limit');

		await checkRateLimit('ip-a');
		await checkRateLimit('ip-a');
		await checkRateLimit('ip-a');
		const blockedA = await checkRateLimit('ip-a');
		const freshB = await checkRateLimit('ip-b');

		expect(blockedA.success).toBe(false);
		expect(freshB.success).toBe(true);
	});

	it('persists across module re-imports (simulating cold starts)', async () => {
		// Same fake store, different module instances — what survives is the
		// blob data, which is the whole point of using Blobs.
		const { store } = makeBlobMap();
		mockBlobsAvailable(store);

		const first = await import('@/lib/rate-limit');
		await first.checkRateLimit('persist-test');
		await first.checkRateLimit('persist-test');
		await first.checkRateLimit('persist-test');

		vi.resetModules();
		mockBlobsAvailable(store);
		const second = await import('@/lib/rate-limit');
		const r4 = await second.checkRateLimit('persist-test');

		expect(r4.success).toBe(false);
	});

	it('returns a future reset timestamp within the 60s window', async () => {
		const { store } = makeBlobMap();
		mockBlobsAvailable(store);
		const { checkRateLimit } = await import('@/lib/rate-limit');

		const before = Date.now();
		const r = await checkRateLimit('reset-test');

		expect(r.reset).toBeGreaterThanOrEqual(before);
		expect(r.reset).toBeLessThanOrEqual(before + 60_500);
	});

	it('resets the counter after the window elapses', async () => {
		const { store } = makeBlobMap();
		mockBlobsAvailable(store);
		vi.useFakeTimers();
		try {
			const { checkRateLimit } = await import('@/lib/rate-limit');
			await checkRateLimit('window-test');
			await checkRateLimit('window-test');
			await checkRateLimit('window-test');
			const blocked = await checkRateLimit('window-test');
			expect(blocked.success).toBe(false);

			vi.setSystemTime(Date.now() + 61_000);

			const allowed = await checkRateLimit('window-test');
			expect(allowed.success).toBe(true);
			expect(allowed.remaining).toBe(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it('falls back to in-memory if Blobs throws mid-request', async () => {
		const failingStore = {
			get: vi.fn(async () => {
				throw new Error('blobs network failure');
			}),
			setJSON: vi.fn(),
		};
		mockBlobsAvailable(failingStore);
		const { checkRateLimit } = await import('@/lib/rate-limit');

		// Should not throw — should degrade to in-memory.
		const r = await checkRateLimit('blobs-down');
		expect(r.success).toBe(true);
	});
});

// --- Pure in-memory fallback (Blobs unavailable, e.g. local astro dev) ---

describe('checkRateLimit (in-memory fallback when Blobs is unavailable)', () => {
	it('still rate-limits correctly when Blobs SDK throws on init', async () => {
		mockBlobsUnavailable();
		const { checkRateLimit } = await import('@/lib/rate-limit');

		await checkRateLimit('no-blobs');
		await checkRateLimit('no-blobs');
		await checkRateLimit('no-blobs');
		const blocked = await checkRateLimit('no-blobs');

		expect(blocked.success).toBe(false);
	});
});

// --- Site-wide daily cap ---

describe('checkDailyLimit', () => {
	it('allows sends up to the limit, then blocks until the next UTC day', async () => {
		vi.stubEnv('CONTACT_DAILY_LIMIT', '2');
		const { store } = makeBlobMap();
		mockBlobsAvailable(store);
		const { checkDailyLimit } = await import('@/lib/rate-limit');

		const r1 = await checkDailyLimit();
		const r2 = await checkDailyLimit();
		const r3 = await checkDailyLimit();

		expect([r1.success, r2.success, r3.success]).toEqual([true, true, false]);
		expect(r1.remaining).toBe(1);
		expect(r3.remaining).toBe(0);
		const reset = new Date(r3.reset);
		expect(reset.getUTCHours()).toBe(0);
		expect(r3.reset).toBeGreaterThan(Date.now());
	});

	it('is shared across callers, unlike the per-IP limit', async () => {
		vi.stubEnv('CONTACT_DAILY_LIMIT', '1');
		const { map, store } = makeBlobMap();
		mockBlobsAvailable(store);
		const { checkDailyLimit, checkRateLimit } = await import('@/lib/rate-limit');

		await checkRateLimit('1.1.1.1');
		expect((await checkDailyLimit()).success).toBe(true);
		await checkRateLimit('2.2.2.2');
		expect((await checkDailyLimit()).success).toBe(false);
		expect([...map.keys()].filter((k) => k.startsWith('daily:'))).toHaveLength(1);
	});

	it('starts a fresh count on a new day', async () => {
		vi.stubEnv('CONTACT_DAILY_LIMIT', '1');
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-12-17T23:59:00Z'));
		const { store } = makeBlobMap();
		mockBlobsAvailable(store);
		const { checkDailyLimit } = await import('@/lib/rate-limit');

		expect((await checkDailyLimit()).success).toBe(true);
		expect((await checkDailyLimit()).success).toBe(false);
		vi.setSystemTime(new Date('2026-12-18T00:01:00Z'));
		expect((await checkDailyLimit()).success).toBe(true);
		vi.useRealTimers();
	});

	it('defaults to 50 per day and falls back to memory without Blobs', async () => {
		mockBlobsUnavailable();
		const { checkDailyLimit } = await import('@/lib/rate-limit');

		const first = await checkDailyLimit();
		expect(first.success).toBe(true);
		expect(first.remaining).toBe(49);
	});
});
