// Runs the n8n Cloud verification lint on the packed package. Run it after `npm run build`.
// The real scanner also checks npm provenance and the GitHub source. This script does not.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyzePackage } from '@n8n/scan-community-package/dist/scanner.js';

const ansi = /\u001b\[[0-9;]*m/g;
const clean = (text) => String(text).replace(ansi, '');

const tmp = mkdtempSync(join(tmpdir(), 'scan-intacct-'));
let passed = false;

try {
	const packOutput = execFileSync('npm', ['pack', '--json', '--pack-destination', tmp], {
		encoding: 'utf8',
		shell: process.platform === 'win32',
	});
	// npm 11 prints an array. npm 12 prints an object with the package name as the key.
	const [{ filename }] = Object.values(JSON.parse(packOutput));

	const extractDir = join(tmp, 'extracted');
	mkdirSync(extractDir);
	// Relative paths, because GNU tar on Windows reads a drive letter as a remote host.
	execFileSync('tar', ['-xzf', filename, '-C', 'extracted'], { cwd: tmp });

	const packageDir = join(extractDir, readdirSync(extractDir)[0]);
	const result = await analyzePackage(packageDir, ['**/*.js', 'package.json']);

	if (result.passed) {
		passed = true;
		console.log('PASSED');
	} else {
		console.error(`FAILED: ${clean(result.message)}`);
		if (result.details) console.error(clean(result.details));
	}
} catch (error) {
	console.error(clean(error instanceof Error ? error.message : error));
} finally {
	rmSync(tmp, { recursive: true, force: true });
}

process.exit(passed ? 0 : 1);
