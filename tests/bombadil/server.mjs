// Serves the built site in dist/ for Bombadil, with a stand-in for the contact API.
//
// Bombadil clicks and types at random, so it must never reach a real deploy:
// every valid contact form submission there would send a real email and use up
// the Resend quota and the shared rate limit. Nothing here imports the site's
// server code, so a run has no Resend key and no way to send mail.
//
// Browser error reports are cut off too: the Sentry DSN compiled into the
// bundle is rewritten to a host under .invalid, which never resolves (RFC 2606).

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';

const MIME_TYPES = {
	'.css': 'text/css; charset=utf-8',
	'.html': 'text/html; charset=utf-8',
	'.ico': 'image/x-icon',
	'.jpeg': 'image/jpeg',
	'.jpg': 'image/jpeg',
	'.js': 'text/javascript; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.png': 'image/png',
	'.svg': 'image/svg+xml',
	'.txt': 'text/plain; charset=utf-8',
	'.webp': 'image/webp',
	'.woff2': 'font/woff2',
	'.xml': 'application/xml; charset=utf-8',
};
const TEXT_TYPES = new Set(['.css', '.html', '.js', '.json', '.svg', '.txt', '.xml']);

// What the real route (src/pages/api/emails.ts) can answer to a valid
// submission. Served in turn, so one run sees every outcome.
const OUTCOMES = [
	{ status: 200, body: { message: 'Email sent successfully' } },
	{ status: 429, body: { error: 'Too many requests' } },
	{ status: 200, body: { message: 'Email sent successfully' } },
	{ status: 429, body: { error: 'Daily limit reached' } },
	{ status: 502, body: { error: 'Email service unavailable' } },
	{ status: 504, body: { error: 'The email service timed out.' } },
];

/** Point every Sentry host at one that cannot resolve. */
export function withoutSentry(text) {
	return text.replace(/\bsentry\.io\b/g, 'sentry.invalid');
}

/** The same limits as src/lib/schemas.ts: the form must not send anything else. */
export function isValidSubmission(body) {
	const length = (value) => (typeof value === 'string' ? value.trim().length : 0);
	return (
		length(body?.name) >= 2 &&
		length(body?.name) <= 100 &&
		/^\S+@\S+\.\S+$/.test(String(body?.email).trim()) &&
		length(body?.email) <= 254 &&
		length(body?.message) >= 10 &&
		length(body?.message) <= 5000
	);
}

/** The CSP that CI ships in dist/_headers, so the site runs under its real policy. */
async function readCsp(distDir) {
	const headers = await readFile(join(distDir, '_headers'), 'utf8');
	const csp = headers.match(/^\s*Content-Security-Policy:\s*(.+)$/m)?.[1];
	if (!csp) throw new Error('No Content-Security-Policy in dist/_headers: run `bun run build`');
	// This server speaks plain HTTP, so nothing may be upgraded to HTTPS.
	const directives = csp.split(';').map((directive) => directive.trim());
	return withoutSentry(
		directives.filter((directive) => directive !== 'upgrade-insecure-requests').join('; '),
	);
}

async function readBody(request) {
	const chunks = [];
	for await (const chunk of request) chunks.push(chunk);
	return Buffer.concat(chunks).toString('utf8');
}

/** Resolve a URL path the way Netlify does: the file itself, or its index.html. */
async function findFile(distDir, pathname) {
	const path = normalize(join(distDir, decodeURIComponent(pathname)));
	if (path !== distDir && !path.startsWith(distDir + sep)) return null;
	const candidates = extname(path) ? [path] : [join(path, 'index.html'), `${path}.html`];
	for (const file of candidates) {
		try {
			return { file, content: await readFile(file) };
		} catch {
			// try the next one
		}
	}
	return null;
}

/** Start the server. `submissions` counts what the contact form sent to the stand-in. */
export async function startServer({ distDir, port }) {
	const csp = await readCsp(distDir);
	const submissions = { valid: 0, invalid: 0 };

	const answerContactForm = async (request, response) => {
		let body = null;
		try {
			body = JSON.parse(await readBody(request));
		} catch {
			// counted as invalid below
		}
		let outcome = { status: 400, body: { error: 'Invalid input' } };
		if (isValidSubmission(body)) {
			outcome = OUTCOMES[submissions.valid % OUTCOMES.length];
			submissions.valid++;
		} else {
			submissions.invalid++;
		}
		response.writeHead(outcome.status, { 'Content-Type': 'application/json' });
		response.end(JSON.stringify(outcome.body));
	};

	const serveFile = async (pathname, response) => {
		const found = await findFile(distDir, pathname);
		const { file, content } = found ?? {
			file: '404.html',
			content: await readFile(join(distDir, '404.html')),
		};
		const extension = extname(file);
		response.writeHead(found ? 200 : 404, {
			'Content-Type': MIME_TYPES[extension] ?? 'application/octet-stream',
			'Content-Security-Policy': csp,
			'Cache-Control': 'no-store',
		});
		response.end(TEXT_TYPES.has(extension) ? withoutSentry(content.toString('utf8')) : content);
	};

	const server = createServer(async (request, response) => {
		try {
			const { pathname } = new URL(request.url, 'http://localhost');
			if (pathname === '/api/emails' && request.method === 'POST') {
				await answerContactForm(request, response);
			} else {
				await serveFile(pathname, response);
			}
		} catch (error) {
			console.error('bombadil server:', error);
			if (!response.headersSent) response.writeHead(500);
			response.end();
		}
	});

	await new Promise((resolve, reject) => {
		server.once('error', reject);
		// Loopback only: nothing outside this machine can reach it.
		server.listen(port, '127.0.0.1', resolve);
	});
	return { server, submissions };
}
