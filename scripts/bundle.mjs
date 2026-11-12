// n8n Cloud allows no runtime dependencies, so libraries are inlined into each entry point.
// Credentials are entry points too, because they import the shared XML code.
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';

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
	legalComments: 'linked',
	logLevel: 'info',
});
