import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer } from '../bombadil/server.mjs';

const PORT = 4398;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const VALID = { name: 'Ada', email: 'ada@example.com', message: 'Hello there, this is a test.' };

const submit = (body: unknown) =>
	fetch(`${ORIGIN}/api/emails`, { method: 'POST', body: JSON.stringify(body) });

describe('bombadil stand-in server', () => {
	const distDir = mkdtempSync(join(tmpdir(), 'bombadil-dist-'));
	let server: Server;
	let submissions: { valid: number; invalid: number };

	beforeAll(async () => {
		writeFileSync(join(distDir, 'index.html'), '<h1>Home</h1>');
		writeFileSync(join(distDir, '404.html'), '<h1>Not found</h1>');
		writeFileSync(join(distDir, 'app.js'), 'init("https://key@o1.ingest.us.sentry.io/2")');
		writeFileSync(
			join(distDir, '_headers'),
			"/*\n  Content-Security-Policy: default-src 'self'; connect-src 'self' https://o1.ingest.us.sentry.io; upgrade-insecure-requests\n",
		);
		({ server, submissions } = await startServer({ distDir, port: PORT }));
	});

	afterAll(() => {
		server.close();
		rmSync(distDir, { recursive: true, force: true });
	});

	it('answers the contact form itself and walks through every outcome', async () => {
		const statuses: number[] = [];
		for (let i = 0; i < 6; i++) statuses.push((await submit(VALID)).status);

		expect(statuses).toEqual([200, 429, 200, 429, 502, 504]);
		expect(submissions.valid).toBe(6);
	});

	it('rejects input the form should have stopped', async () => {
		expect((await submit({ ...VALID, name: ' A ' })).status).toBe(400);
		expect((await submit({ ...VALID, email: 'nope' })).status).toBe(400);
		expect((await submit({ ...VALID, message: 'Short' })).status).toBe(400);
		expect(submissions.invalid).toBe(3);
	});

	it('never lets the browser reach Sentry', async () => {
		const script = await (await fetch(`${ORIGIN}/app.js`)).text();
		expect(script).toContain('.sentry.invalid/');
		expect(script).not.toContain('sentry.io');
	});

	it('keeps the built CSP, minus the HTTPS upgrade', async () => {
		const csp = (await fetch(ORIGIN)).headers.get('content-security-policy');
		expect(csp).toContain("default-src 'self'");
		expect(csp).not.toContain('upgrade-insecure-requests');
		expect(csp).not.toContain('sentry.io');
	});

	it('serves the 404 page for unknown paths and nothing outside dist', async () => {
		expect((await fetch(`${ORIGIN}/missing`)).status).toBe(404);
		expect((await fetch(`${ORIGIN}/..%2f..%2fetc%2fpasswd`)).status).toBe(404);
	});
});
