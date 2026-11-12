#!/usr/bin/env node
// Blocks commits, commit messages and other text that contain a term from the
// private, gitignored `.forbidden-terms` file.
//
// Usage:
//   node scripts/check-forbidden-terms.mjs staged          staged files and paths
//   node scripts/check-forbidden-terms.mjs msg <file>      commit message file
//   node scripts/check-forbidden-terms.mjs all             all tracked files
//   node scripts/check-forbidden-terms.mjs text [file]     a file or stdin (PR text, release notes)

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
// A linked worktree does not have the gitignored list, so also look in the main worktree.
const commonDir = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
	encoding: 'utf8',
}).trim();
const termsFile = [join(root, '.forbidden-terms'), join(dirname(commonDir), '.forbidden-terms')].find(
	(path) => existsSync(path),
);

if (!termsFile) {
	console.warn('check-forbidden-terms: no .forbidden-terms file. Skipping the check.');
	process.exit(0);
}

const terms = readFileSync(termsFile, 'utf8')
	.split(/\r?\n/)
	.map((line) => line.trim())
	.filter((line) => line && !line.startsWith('#'));

if (terms.length === 0) process.exit(0);

const lowerTerms = terms.map((term) => term.toLowerCase());

function findHits(source, text) {
	const hits = [];
	const lines = text.split(/\r?\n/);
	lines.forEach((line, index) => {
		const lower = line.toLowerCase();
		lowerTerms.forEach((term, termIndex) => {
			if (lower.includes(term)) hits.push(`${source}:${index + 1}: "${terms[termIndex]}"`);
		});
	});
	return hits;
}

function git(args) {
	return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
}

function isBinary(text) {
	return text.includes('\u0000');
}

function checkGitObjects(paths, readContent) {
	const hits = [];
	for (const path of paths) {
		hits.push(...findHits(`${path} (path)`, path));
		const content = readContent(path);
		if (content !== undefined && !isBinary(content)) hits.push(...findHits(path, content));
	}
	return hits;
}

const [mode, arg] = process.argv.slice(2);
let hits = [];

switch (mode) {
	case 'staged': {
		const paths = git(['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'])
			.split('\u0000')
			.filter(Boolean);
		hits = checkGitObjects(paths, (path) => git(['show', `:${path}`]));
		break;
	}
	case 'all': {
		const paths = git(['ls-files', '-z']).split('\u0000').filter(Boolean);
		hits = checkGitObjects(paths, (path) => {
			const full = join(root, path);
			return existsSync(full) ? readFileSync(full, 'utf8') : undefined;
		});
		break;
	}
	case 'msg': {
		hits = findHits('commit message', readFileSync(arg, 'utf8'));
		break;
	}
	case 'text': {
		const text = arg ? readFileSync(arg, 'utf8') : readFileSync(0, 'utf8');
		hits = findHits(arg ?? 'stdin', text);
		break;
	}
	default:
		console.error('Usage: check-forbidden-terms.mjs <staged|all|msg <file>|text [file]>');
		process.exit(2);
}

if (hits.length > 0) {
	console.error('check-forbidden-terms: forbidden terms found. Remove them before you continue.');
	for (const hit of hits) console.error(`  ${hit}`);
	process.exit(1);
}
