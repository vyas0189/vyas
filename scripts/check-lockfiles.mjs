// CI installs from bun.lock, but Renovate and Dependabot only see package-lock.json.
// A lockfile-only security bump that lands in package-lock.json alone never ships
// (astro sat at a vulnerable version for months this way, and a transitive minimatch
// fix did the same in Dec 2026), so fail when:
//   - the two lockfiles resolve any direct dependency to different versions, or
//   - bun.lock holds any package, direct or transitive, at a lower version than
//     package-lock.json does.
// bun.lock may be ahead of package-lock.json; that never hides a fix.
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const npmLock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
// bun.lock is JSONC: strip trailing commas before parsing.
const bunLock = JSON.parse(readFileSync('bun.lock', 'utf8').replace(/,(\s*[}\]])/g, '$1'));

const compareVersions = (a, b) => {
	const [coreA, preA] = a.split('-', 2);
	const [coreB, preB] = b.split('-', 2);
	const partsA = coreA.split('+')[0].split('.').map(Number);
	const partsB = coreB.split('+')[0].split('.').map(Number);
	for (let i = 0; i < 3; i++) {
		const diff = (partsA[i] || 0) - (partsB[i] || 0);
		if (diff) return diff;
	}
	// A release outranks its prereleases.
	if (preA === undefined || preB === undefined) return (preA ? -1 : 0) - (preB ? -1 : 0);
	return preA.localeCompare(preB, undefined, { numeric: true });
};
const highest = (versions) => [...versions].sort(compareVersions).at(-1);

const collect = (map, name, version) => {
	if (!map.has(name)) map.set(name, new Set());
	map.get(name).add(version);
};

const npmVersions = new Map();
for (const [path, entry] of Object.entries(npmLock.packages ?? {})) {
	if (!path || entry.link || !entry.version) continue;
	const name = entry.name ?? path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
	collect(npmVersions, name, entry.version);
}
const bunVersions = new Map();
for (const [id] of Object.values(bunLock.packages ?? {})) {
	const at = id.lastIndexOf('@');
	collect(bunVersions, id.slice(0, at), id.slice(at + 1));
}

const problems = [];

const direct = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
for (const name of direct) {
	const npmVersion = npmLock.packages?.[`node_modules/${name}`]?.version;
	const bunEntry = bunLock.packages?.[name]?.[0];
	const bunVersion = bunEntry?.slice(bunEntry.lastIndexOf('@') + 1);
	if (npmVersion !== bunVersion) {
		problems.push(
			`${name}: package-lock.json ${npmVersion ?? 'missing'}, bun.lock ${bunVersion ?? 'missing'}`,
		);
	}
}

for (const [name, versions] of npmVersions) {
	const bun = bunVersions.get(name);
	if (!bun) continue; // Platform-specific optional packages can exist in one lockfile only.
	const npmHighest = highest(versions);
	const bunHighest = highest(bun);
	if (compareVersions(bunHighest, npmHighest) < 0) {
		problems.push(`${name}: bun.lock ${bunHighest} is behind package-lock.json ${npmHighest}`);
	}
}

if (problems.length) {
	console.error('Lockfiles disagree:');
	for (const line of problems) console.error(`  ${line}`);
	console.error(
		'Run `bun update <package>` (or regenerate bun.lock) and `npm install --package-lock-only`, then commit both lockfiles.',
	);
	process.exit(1);
}
console.log(
	`Lockfiles agree on ${direct.length} direct dependencies; bun.lock is not behind on any of ${npmVersions.size} packages.`,
);
