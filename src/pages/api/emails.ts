import * as Sentry from '@sentry/astro';
import type { APIRoute } from 'astro';
import React from 'react';
import { Resend } from 'resend';
import { ContactEmail } from '@/components/ui/contact-email';
import { checkDailyLimit, checkRateLimit } from '@/lib/rate-limit';
import { formSchema, HONEYPOT_FIELD } from '@/lib/schemas';

export const prerender = false;

// Read at runtime only. Since Astro 6, import.meta.env values are inlined into
// the bundle at build time, so any build run with the key set (a local .env, a
// CI secret) would bake the Resend key into the function code that gets
// uploaded and deployed.
const { RESEND_API_KEY, RESEND_FROM_EMAIL, RESEND_TO_EMAIL } = process.env;

// Created on first use, after the env check below: the SDK throws at
// construction when the key is missing, which would crash the function on
// import instead of returning the handled 500 and reporting it to Sentry.
let resend: Resend | undefined;
const getResend = () => {
	resend ??= new Resend(RESEND_API_KEY);
	return resend;
};

// Scripts that fill every input also fill the form's hidden honeypot field.
// Those submissions get a normal-looking success and nothing is sent.
const isHoneypotFilled = (body: unknown): boolean => {
	if (!body || typeof body !== 'object') return false;
	const value = (body as Record<string, unknown>)[HONEYPOT_FIELD];
	return typeof value === 'string' ? value.trim() !== '' : value != null;
};

const sentResponse = () =>
	new Response(JSON.stringify({ message: 'Email sent successfully' }), {
		status: 200,
		headers: { 'Content-Type': 'application/json' },
	});

class TimeoutError extends Error {
	constructor() {
		super('Resend request timed out');
		this.name = 'TimeoutError';
	}
}

export const POST: APIRoute = async ({ request, clientAddress }) => {
	// Rate limiting. Deliberately no x-forwarded-for fallback: that header is
	// client-controlled, which would let callers mint their own buckets. When
	// the adapter can't supply an address, everyone shares the 'unknown' bucket.
	const ip = clientAddress || 'unknown';
	const limit = await checkRateLimit(ip);
	if (!limit.success) {
		return new Response(JSON.stringify({ error: 'Too many requests' }), {
			status: 429,
			headers: {
				'Content-Type': 'application/json',
				'Retry-After': String(Math.max(1, Math.ceil((limit.reset - Date.now()) / 1000))),
			},
		});
	}

	// Check Content-Type header
	const contentType = request.headers.get('content-type');
	if (!contentType?.includes('application/json')) {
		return new Response(JSON.stringify({ error: 'Content-Type must be application/json' }), {
			status: 400,
			headers: { 'Content-Type': 'application/json' },
		});
	}

	if (!RESEND_API_KEY || !RESEND_FROM_EMAIL || !RESEND_TO_EMAIL) {
		Sentry.captureMessage('Resend env vars missing', 'fatal');
		return new Response(JSON.stringify({ error: 'Server configuration error' }), {
			status: 500,
			headers: { 'Content-Type': 'application/json' },
		});
	}

	// Parse and validate JSON input
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return new Response(JSON.stringify({ error: 'Invalid JSON format' }), {
			status: 400,
			headers: { 'Content-Type': 'application/json' },
		});
	}

	if (isHoneypotFilled(body)) return sentResponse();

	// Validate input against schema
	const validation = formSchema.safeParse(body);
	if (!validation.success) {
		return new Response(
			JSON.stringify({
				error: 'Invalid input',
				fields: validation.error.issues.map((i) => ({
					path: i.path.join('.'),
					message: i.message,
				})),
			}),
			{
				status: 400,
				headers: { 'Content-Type': 'application/json' },
			},
		);
	}

	const { name, email, message } = validation.data;

	// Counted only once a submission is valid and about to send.
	const daily = await checkDailyLimit();
	if (!daily.success) {
		Sentry.captureMessage('Contact form daily limit reached', 'warning');
		return new Response(JSON.stringify({ error: 'Daily limit reached' }), {
			status: 429,
			headers: {
				'Content-Type': 'application/json',
				'Retry-After': String(Math.max(1, Math.ceil((daily.reset - Date.now()) / 1000))),
			},
		});
	}

	let timeoutId: ReturnType<typeof setTimeout> | undefined;
	try {
		const sendPromise = getResend().emails.send({
			from: `Vyas's Website <${RESEND_FROM_EMAIL}>`,
			to: [RESEND_TO_EMAIL],
			// Hitting Reply answers the visitor, not the site's own sending address.
			replyTo: email,
			subject: 'Email from Contact Form',
			react: React.createElement(ContactEmail, { name, email, message }),
		});
		// If the timeout wins the race, the send may still settle later — swallow
		// that late rejection so it can't surface as an unhandled rejection.
		sendPromise.catch(() => {});

		const timeoutPromise = new Promise<never>((_, reject) => {
			timeoutId = setTimeout(() => reject(new TimeoutError()), 8000);
		});

		const { error } = (await Promise.race([sendPromise, timeoutPromise])) as Awaited<
			typeof sendPromise
		>;

		if (error) {
			const statusCode = (error as { statusCode?: number }).statusCode;

			if (statusCode === 429) {
				return new Response(JSON.stringify({ error: 'Too many requests' }), {
					status: 429,
					headers: {
						'Content-Type': 'application/json',
						'Retry-After': '60',
					},
				});
			}

			if (typeof statusCode === 'number' && statusCode >= 500) {
				Sentry.captureException(error, {
					tags: { route: 'emails', resend_status: statusCode },
				});
				return new Response(JSON.stringify({ error: 'Email service unavailable' }), {
					status: 502,
					headers: { 'Content-Type': 'application/json' },
				});
			}

			Sentry.captureException(error, {
				tags: { route: 'emails', resend_status: statusCode },
			});
			return new Response(JSON.stringify({ error: 'Failed to send email' }), {
				status: 500,
				headers: { 'Content-Type': 'application/json' },
			});
		}

		return sentResponse();
	} catch (e: unknown) {
		if (e instanceof TimeoutError) {
			// The send may still have completed after we stopped waiting — tell the
			// user honestly rather than implying outright failure.
			Sentry.captureException(e, {
				tags: { route: 'emails', resend_status: 504 },
			});
			return new Response(
				JSON.stringify({
					error: 'The email service timed out. Your message may still have been sent.',
				}),
				{
					status: 504,
					headers: { 'Content-Type': 'application/json' },
				},
			);
		}

		const err = e as { name?: string; code?: string; statusCode?: number } | undefined;
		console.error('emails.handler.error', {
			name: err?.name,
			code: err?.code,
			statusCode: err?.statusCode,
		});
		Sentry.captureException(e, {
			tags: { route: 'emails', resend_status: err?.statusCode },
		});
		return new Response(JSON.stringify({ error: 'Failed to send email' }), {
			status: 500,
			headers: { 'Content-Type': 'application/json' },
		});
	} finally {
		clearTimeout(timeoutId);
	}
};

// Any method other than POST (Astro matches specific exports first).
export const ALL: APIRoute = () =>
	new Response(JSON.stringify({ error: 'Method not allowed' }), {
		status: 405,
		headers: { 'Content-Type': 'application/json', Allow: 'POST' },
	});
