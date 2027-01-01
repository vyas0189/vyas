// Runs Bombadil (https://github.com/antithesishq/bombadil) against the built site.
//
//   bun run build && bun run test:bombadil
//
// Extra arguments go to `bombadil browser test`, for example to replay a trace
// downloaded from CI:
//
//   bun run test:bombadil --reproduce path/to/trace.bin
//
// Exits 0 when every property held and 2 when Bombadil found a violation.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './server.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const distDir = join(root, 'dist');
const reportDir = join(root, 'bombadil-report');

if (!existsSync(join(distDir, 'index.html'))) {
	console.error('bombadil: no built site in dist/. Run `bun run build` first.');
	process.exit(1);
}
mkdirSync(reportDir, { recursive: true });

// Fixed, because a trace only replays against the origin it was recorded on.
const PORT = 4399;
const { server, submissions } = await startServer({ distDir, port: PORT });

const extraArgs = process.argv.slice(2);
// Bombadil refuses a time limit when replaying: the trace decides the length.
const isReplay = extraArgs.some((arg) => arg.startsWith('--reproduce'));
const args = [
	'browser',
	'test',
	'--headless',
	// Inline scripts stay as built, so their hashes still match the site's CSP.
	'--instrument-javascript=files',
	...(isReplay ? [] : [`--time-limit=${process.env.BOMBADIL_TIME_LIMIT || '1m'}`]),
	`--output-path=${join(reportDir, isReplay ? 'replay.bin' : 'trace.bin')}`,
	'--output-path-overwrite',
	// GitHub's runners block the namespaces Chrome's sandbox needs. The pages
	// under test are only the site's own.
	...(process.env.CI ? ['--no-sandbox'] : []),
	...extraArgs,
	`http://127.0.0.1:${PORT}`,
	'tests/bombadil/specification.ts',
];

const exitCode = await new Promise((resolve) => {
	const child = spawn(join(root, 'node_modules/.bin/bombadil'), args, {
		cwd: root,
		stdio: 'inherit',
	});
	child.on('error', (error) => {
		console.error(`bombadil: ${error.message}`);
		resolve(1);
	});
	child.on('exit', (code) => resolve(code ?? 1));
});

server.close();
server.closeAllConnections();
console.log(
	`Contact form submissions answered by the stand-in API (no email sent): ${submissions.valid} valid, ${submissions.invalid} invalid.`,
);
process.exit(exitCode);
