// n8n Cloud allows no runtime dependencies, so libraries are inlined into each entry point.
// Credentials are entry points too, because they import the shared XML code.
import { build } from 'esbuild';
import { readdirSync, readFileSync, rmdirSync, rmSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const entryPoints = [...pkg.n8n.nodes, ...pkg.n8n.credentials].map((output) => ({
	in: output.replace(/^dist\//, '').replace(/\.js$/, '.ts'),
	out: output.replace(/^dist\//, '').replace(/\.js$/, ''),
}));

await build({
	entryPoints,
	outdir: 'dist',
	bundle: true,
	platform: 'node',
	format: 'cjs',
	target: 'node20',
	external: ['n8n-workflow'],
	sourcemap: true,
	sourcesContent: false,
	legalComments: 'linked',
	logLevel: 'info',
});

// `n8n-node build` also emits the unbundled tsc output. n8n loads only the bundles, their codex
// files and the icons, so the package keeps only those.
const bundles = new Set(entryPoints.map(({ out }) => `${out}.js`));
const keep = (path) =>
	bundles.has(path.replace(/\.(map|LEGAL\.txt)$/, '')) ||
	path.endsWith('.node.json') ||
	path.endsWith('.svg');

const prune = (dir) => {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) {
			prune(full);
			if (readdirSync(full).length === 0) rmdirSync(full);
		} else if (!keep(relative('dist', full).split(sep).join('/'))) {
			rmSync(full);
		}
	}
};

prune('dist');
