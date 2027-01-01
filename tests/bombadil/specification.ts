// What must hold on this site whatever a visitor does. Bombadil explores the
// built site at random and checks every exported property in every state.
// See run.mjs for how to run it and server.mjs for why it can't send email.

import { always, next, now } from '@antithesishq/bombadil';
import type { StringGenerator } from '@antithesishq/bombadil/actions';
import { actions, extract, getFingerprint } from '@antithesishq/bombadil/browser';

// Bombadil's own actions (random clicks, typing, scrolling, resizing, history)
// and two of its four checks. The other two, uncaught exceptions and unhandled
// rejections, are replaced by noUnexpectedErrors below.
export { defaultActions } from '@antithesishq/bombadil/browser/defaults';
export {
	noConsoleErrors,
	noHttpErrorCodes,
} from '@antithesishq/bombadil/browser/defaults/properties';

// --- Every page ---

// Errors that libraries raise when a visitor interrupts a page change. The next
// page still works, and nothing in this repo throws or could catch them.
const KNOWN_ERRORS = [
	// Resizing mid-transition makes the browser abandon the animation, and
	// Astro's ClientRouter leaves that rejection unhandled.
	/Transition was (aborted|skipped)/,
	// Leaving /contact before the form has hydrated: Astro unmounts the island
	// and React reports that it fell back to client rendering.
	/Minified React error #424;/,
];

const errors = extract((state) =>
	state.errors.uncaughtExceptions.map(({ text, remote_object: thrown }) =>
		`${text} ${thrown?.description ?? thrown?.value ?? ''}`.split('\n')[0].trim(),
	),
);

export const noUnexpectedErrors = always(() =>
	errors.current.every((error) => KNOWN_ERRORS.some((known) => known.test(error))),
);

const page = extract((state) => {
	const root = state.document.documentElement;
	return {
		title: state.document.title,
		headings: state.document.querySelectorAll('h1').length,
		// While a page change animates, its overlay also covers the scrollbar and
		// counts as content that much wider than the page.
		isAnimating: root.matches(':active-view-transition'),
		overflow: root.scrollWidth - root.clientWidth,
		query: state.window.location.search,
	};
});

export const everyPageHasATitle = always(() => page.current.title.trim() !== '');

export const everyPageHasOneMainHeading = always(() => page.current.headings === 1);

export const pageNeverScrollsSideways = always(
	() => page.current.isAnimating || page.current.overflow <= 1,
);

// --- Navigation (src/components/Navigation.astro) ---

const navigation = extract((state) => {
	const normalize = (path: string) => path.replace(/(.)\/$/, '$1');
	const links = [...state.document.querySelectorAll<HTMLAnchorElement>('#site-nav a')];
	const path = normalize(state.window.location.pathname);
	return {
		path,
		expected: links.map((link) => link.getAttribute('href')).filter((href) => href === path),
		current: links
			.filter((link) => link.getAttribute('aria-current') === 'page')
			.map((link) => link.getAttribute('href')),
	};
});

// The header persists across view transitions, so the marked link may trail the
// URL for a moment. It has to catch up before two more actions on the same page.
export const navMarksTheCurrentPage = always(() => {
	const { path } = navigation.current;
	const settled = () => {
		const { path: pathNow, expected, current } = navigation.current;
		return pathNow !== path || current.join() === expected.join();
	};
	return now(settled).or(next(now(settled).or(next(settled))));
});

// --- Theme (src/components/Navigation.astro, src/layouts/Layout.astro) ---

const theme = extract((state) => {
	const toggle = state.document.querySelector<HTMLElement>('#theme-toggle');
	const stored = state.window.localStorage.getItem('theme');
	return {
		// Set once the header's script has taken over the menu.
		ready: toggle?.dataset.bound === 'true',
		choice: stored === 'light' || stored === 'dark' ? stored : 'system',
		osIsDark: state.window.matchMedia('(prefers-color-scheme: dark)').matches,
		isDark: state.document.documentElement.classList.contains('dark'),
		checked: [...state.document.querySelectorAll<HTMLElement>('.theme-option')]
			.filter((option) => option.getAttribute('aria-checked') === 'true')
			.map((option) => option.dataset.theme ?? ''),
		menuIsOpen: state.document.querySelector('#theme-menu')?.classList.contains('open') ?? false,
		menuSaysOpen: toggle?.getAttribute('aria-expanded') === 'true',
	};
});

export const pageUsesTheChosenTheme = always(() => {
	const { choice, osIsDark, isDark } = theme.current;
	return isDark === (choice === 'dark' || (choice === 'system' && osIsDark));
});

export const themeMenuChecksTheChosenTheme = always(
	() => !theme.current.ready || theme.current.checked.join() === theme.current.choice,
);

export const themeMenuAnnouncesItsState = always(
	() => theme.current.menuIsOpen === theme.current.menuSaysOpen,
);

// --- Contact form (src/components/contact-form.tsx) ---

const form = extract((state) => {
	const value = (name: string) =>
		state.document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`form [name="${name}"]`)
			?.value ?? '';
	return {
		name: value('name'),
		email: value('email'),
		message: value('message'),
		honeypot: value('fax'),
		status: state.document.querySelector('form [role="status"]')?.textContent?.trim() ?? '',
	};
});

const FAILURES = [
	'Too many submissions',
	'The contact form is busy',
	'Email service is having issues',
	'The request timed out',
];

// The stand-in API answers 400 to anything outside the form's own limits, which
// the form reports as "Something went wrong".
export const formOnlySendsValidInput = always(
	() => !form.current.status.startsWith('Something went wrong'),
);

// In the next two, a changed status marks a new result: the stand-in API never
// gives the same answer twice in a row.
export const formClearsAfterSending = always(() => {
	const before = form.current;
	return next(() => {
		const { status, message } = form.current;
		const justSent = status.startsWith('Message sent') && status !== before.status;
		// Visitors may already be typing the next message.
		return !justSent || before.message === '' || !message.includes(before.message);
	});
});

export const formKeepsInputWhenSendingFails = always(() => {
	const before = form.current;
	return next(() => {
		const { status, name, email, message } = form.current;
		const justFailed =
			status !== before.status && FAILURES.some((failure) => status.startsWith(failure));
		return !justFailed || (name !== '' && email !== '' && message !== '');
	});
});

// People can't see this field, and the API silently drops a message that has it.
export const honeypotStaysEmpty = always(() => form.current.honeypot === '');

export const formInputNeverEndsUpInTheUrl = always(
	() => !/[?&](name|email|message)=/.test(page.current.query),
);

// --- Extra actions ---

const contactForm = extract((state) => {
	const point = (element: Element | null) => {
		if (!element) return null;
		const { left, top, width, height } = element.getBoundingClientRect();
		const center = { x: left + width / 2, y: top + height / 2 };
		const visible = center.y > 0 && center.y < state.window.innerHeight;
		return visible ? { fingerprint: getFingerprint(element), point: center } : null;
	};
	const field = (name: 'name' | 'email' | 'message') => {
		const element = state.document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
			`form [name="${name}"]`,
		);
		return {
			name,
			target: point(element),
			isEmpty: element?.value === '',
			isFocused: element !== null && element === state.document.activeElement,
		};
	};
	return {
		fields: [field('name'), field('email'), field('message')],
		submit: point(state.document.querySelector('form button[type="submit"]:not(:disabled)')),
	};
});

// Bombadil's own email generator makes addresses the form mostly rejects, which
// the default actions already cover.
const PLAUSIBLE_INPUT = {
	name: { Text: [2, 100] },
	email: { Regexp: '[a-z]{1,20}@[a-z]{2,20}\\.(com|org|dev)' },
	message: { Text: [10, 200] },
} satisfies Record<string, StringGenerator>;

// A complete submission takes seven steps in the right places, which random
// exploration almost never strings together. This offers the next useful step,
// mixed in with everything else Bombadil does.
export const fillContactForm = actions(() => {
	const { fields, submit } = contactForm.current;
	const focused = fields.find((field) => field.isFocused && field.isEmpty);
	if (focused) return [{ TypeText: { text: PLAUSIBLE_INPUT[focused.name] } }];
	const empty = fields.flatMap(({ isEmpty, target }) =>
		isEmpty && target ? [{ Click: target }] : [],
	);
	if (empty.length > 0) return empty;
	return submit ? [{ Click: submit }] : [];
});
