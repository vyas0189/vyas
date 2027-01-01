import { standardSchemaResolver } from '@hookform/resolvers/standard-schema';
import { Mail, MapPin } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
	Form,
	FormControl,
	FormField,
	FormItem,
	FormLabel,
	FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { type FormValues, formSchema, HONEYPOT_FIELD } from '@/lib/schemas';

const CONTACT_EMAIL = 'vyas0189@gmail.com';

const TIMEOUT_PREFIX =
	"The request timed out — your message may have gone through. If you don't hear back, email";
const SERVICE_DOWN_PREFIX = 'Email service is having issues. Please email';
const GENERIC_PREFIX = 'Something went wrong. Please email';
const BUSY_PREFIX = 'The contact form is busy right now. Please email';

export function ContactForm() {
	const [statusMessage, setStatusMessage] = useState('');
	const honeypotRef = useRef<HTMLInputElement>(null);
	const formRef = useRef<HTMLFormElement>(null);
	const [isReady, setIsReady] = useState(false);

	const form = useForm<FormValues>({
		resolver: standardSchemaResolver(formSchema),
		mode: 'onSubmit',
		reValidateMode: 'onChange',
		defaultValues: {
			name: '',
			email: '',
			message: '',
		},
	});

	// The page ships this form as server-rendered HTML, and until React takes it
	// over, Enter or Send Message would make the browser submit it as a plain GET:
	// nothing is sent and the fields end up in the address. So the button starts
	// disabled, which stops both. React keeps any text typed in the meantime on
	// screen, but the form state still thinks the fields are empty, so copy it over.
	useEffect(() => {
		const fields = formRef.current?.elements;
		for (const name of ['name', 'email', 'message'] as const) {
			const field = fields?.namedItem(name);
			if (
				(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) &&
				field.value
			) {
				form.setValue(name, field.value);
			}
		}
		setIsReady(true);
	}, []);

	// Announce to screen readers and show a toast with a mailto link.
	function reportError(prefix: string) {
		setStatusMessage(`${prefix} ${CONTACT_EMAIL} directly.`);
		toast.error(
			<>
				{prefix}{' '}
				<a href={`mailto:${CONTACT_EMAIL}`} className="underline">
					{CONTACT_EMAIL}
				</a>{' '}
				directly.
			</>,
		);
	}

	async function onSubmit(values: FormValues) {
		try {
			const response = await fetch('/api/emails', {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
				},
				// The honeypot only goes along when something filled it in.
				body: JSON.stringify(
					honeypotRef.current?.value
						? { ...values, [HONEYPOT_FIELD]: honeypotRef.current.value }
						: values,
				),
			});

			if (response.ok) {
				form.reset();
				setStatusMessage('Message sent. Thank you for your message.');
				toast.success('Message sent', {
					description: 'Thank you for your message.',
				});
				return;
			}

			if (response.status === 429) {
				const data = (await response.json().catch(() => null)) as { error?: string } | null;
				if (data?.error === 'Daily limit reached') {
					reportError(BUSY_PREFIX);
					return;
				}
				const msg = 'Too many submissions. Please try again in a minute.';
				setStatusMessage(msg);
				toast.error(msg);
				return;
			}

			if (response.status === 504) reportError(TIMEOUT_PREFIX);
			else if (response.status >= 500) reportError(SERVICE_DOWN_PREFIX);
			else reportError(GENERIC_PREFIX);
		} catch {
			reportError(GENERIC_PREFIX);
		}
	}

	return (
		<div className="flex min-h-[calc(100vh-4rem)] items-center justify-center">
			<div className="w-full max-w-6xl">
				<h1 className="text-4xl font-bold mb-12 text-center">Get in Touch</h1>
				<div className="grid gap-8 md:grid-cols-2 items-start">
					<div>
						<Card className="p-8 bg-card/50 border-border/50">
							<Form {...form}>
								<form
									ref={formRef}
									onSubmit={form.handleSubmit(onSubmit)}
									className="space-y-6"
									noValidate
								>
									<FormField
										control={form.control}
										name="name"
										render={({ field }) => (
											<FormItem>
												<FormLabel className="text-base">Name</FormLabel>
												<FormControl>
													<Input
														placeholder="Enter your name"
														autoComplete="name"
														className="bg-background border-border/50"
														{...field}
													/>
												</FormControl>
												<FormMessage />
											</FormItem>
										)}
									/>
									<FormField
										control={form.control}
										name="email"
										render={({ field }) => (
											<FormItem>
												<FormLabel className="text-base">Email</FormLabel>
												<FormControl>
													<Input
														placeholder="Email Address"
														type="email"
														autoComplete="email"
														inputMode="email"
														className="bg-background border-border/50"
														{...field}
													/>
												</FormControl>
												<FormMessage />
											</FormItem>
										)}
									/>
									<FormField
										control={form.control}
										name="message"
										render={({ field }) => (
											<FormItem>
												<FormLabel className="text-base">Message</FormLabel>
												<FormControl>
													<Textarea
														placeholder="Type in your message here"
														rows={6}
														className="bg-background border-border/50 resize-none"
														{...field}
													/>
												</FormControl>
												<FormMessage />
											</FormItem>
										)}
									/>
									{/* Honeypot: hidden from people and assistive tech, left empty by
									    anyone using the form normally. */}
									<div
										aria-hidden="true"
										className="absolute -left-[10000px] h-px w-px overflow-hidden"
									>
										<label htmlFor={HONEYPOT_FIELD}>Leave this field empty</label>
										<input
											ref={honeypotRef}
											id={HONEYPOT_FIELD}
											name={HONEYPOT_FIELD}
											type="text"
											tabIndex={-1}
											autoComplete="off"
											defaultValue=""
										/>
									</div>
									<Button
										type="submit"
										className="w-full"
										disabled={!isReady || form.formState.isSubmitting}
									>
										{form.formState.isSubmitting ? 'Sending...' : 'Send Message'}
									</Button>
									<p className="text-xs text-muted-foreground text-center">
										By submitting, your message is sent through Resend. See the{' '}
										<a href="/privacy" className="underline hover:text-foreground">
											privacy policy
										</a>{' '}
										for details.
									</p>
									<div aria-live="polite" className="sr-only" role="status">
										{statusMessage}
									</div>
								</form>
							</Form>
						</Card>
					</div>
					<div className="space-y-8 md:pl-4">
						<div>
							<h2 className="text-2xl font-semibold mb-6">Contact Information</h2>
							<div className="space-y-4">
								<div className="flex items-center text-muted-foreground">
									<Mail className="h-5 w-5 mr-3" />
									<a href={`mailto:${CONTACT_EMAIL}`} className="hover:underline">
										{CONTACT_EMAIL}
									</a>
								</div>
								<div className="flex items-center text-muted-foreground">
									<MapPin className="h-5 w-5 mr-3" />
									<span>Houston, Texas</span>
								</div>
							</div>
						</div>
						<div>
							<h2 className="text-2xl font-semibold mb-6">Social Links</h2>
							<div className="flex space-x-4">
								<Button variant="outline" size="icon" asChild>
									<a
										aria-label="GitHub"
										href="https://github.com/vyas0189"
										target="_blank"
										rel="noopener noreferrer"
									>
										<svg
											xmlns="http://www.w3.org/2000/svg"
											width="20"
											height="20"
											viewBox="0 0 24 24"
											fill="none"
											stroke="currentColor"
											strokeWidth="2"
											strokeLinecap="round"
											strokeLinejoin="round"
											className="h-5 w-5"
										>
											<title>GitHub</title>
											<path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4"></path>
											<path d="M9 18c-4.51 2-5-2-7-2"></path>
										</svg>
									</a>
								</Button>
								<Button variant="outline" size="icon" asChild>
									<a
										aria-label="LinkedIn"
										href="https://www.linkedin.com/in/vyas0189/"
										target="_blank"
										rel="noopener noreferrer"
									>
										<svg
											xmlns="http://www.w3.org/2000/svg"
											width="20"
											height="20"
											viewBox="0 0 24 24"
											fill="none"
											stroke="currentColor"
											strokeWidth="2"
											strokeLinecap="round"
											strokeLinejoin="round"
											className="h-5 w-5"
										>
											<title>LinkedIn</title>
											<path d="M16 8a6 6 0 0 1 6 6v7h-4v-7a2 2 0 0 0-2-2 2 2 0 0 0-2 2v7h-4v-7a6 6 0 0 1 6-6z"></path>
											<rect width="4" height="12" x="2" y="9"></rect>
											<circle cx="4" cy="4" r="2"></circle>
										</svg>
									</a>
								</Button>
							</div>
						</div>
					</div>
				</div>
			</div>
		</div>
	);
}
