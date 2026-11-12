import { el, textEl, XmlBuildError } from './writer';

export const SENDER_PLACEHOLDER = '<!--n8n:sender-->';
export const AUTH_PLACEHOLDER = '<!--n8n:auth-->';
export const AUTH_LOGIN_PLACEHOLDER = '<!--n8n:auth-login-->';

export interface BuildRequestOptions {
	controlId: string;
	uniqueId: boolean;
	transaction?: boolean;
	functions: string[];
	/** Use the login block even when the credential holds a session. */
	forceLogin?: boolean;
}

export function assertNoPlaceholders(userXml: string): void {
	if (/<!--\s*n8n:/i.test(userXml)) {
		throw new XmlBuildError('XML must not contain n8n placeholders');
	}
}

export function buildRequest(options: BuildRequestOptions): string {
	if (!options.controlId) throw new XmlBuildError('A control ID is required');
	if (options.functions.length === 0) throw new XmlBuildError('At least one function is required');
	options.functions.forEach(assertNoPlaceholders);
	const control =
		SENDER_PLACEHOLDER +
		textEl('controlid', options.controlId) +
		textEl('uniqueid', options.uniqueId) +
		textEl('dtdversion', '3.0') +
		textEl('includewhitespace', false);
	const authentication = options.forceLogin ? AUTH_LOGIN_PLACEHOLDER : AUTH_PLACEHOLDER;
	const operation = el(
		'operation',
		[el('authentication', [authentication]), el('content', options.functions)],
		options.transaction === undefined ? undefined : { transaction: options.transaction },
	);
	return `<?xml version="1.0" encoding="UTF-8"?>${el('request', [el('control', [control]), operation])}`;
}

export interface LoginValues {
	userId: string;
	companyId: string;
	password: string;
	locationId?: string;
	clientId?: string;
}

export interface FillPlaceholdersOptions {
	senderId: string;
	senderPassword: string;
	sessionId?: string;
	login: LoginValues;
}

function replaceOnce(xml: string, placeholder: string, replacement: string): string {
	const parts = xml.split(placeholder);
	if (parts.length !== 2) {
		throw new XmlBuildError(
			`Placeholder ${placeholder} must appear exactly once, found ${parts.length - 1}`,
		);
	}
	return parts[0] + replacement + parts[1];
}

function loginBlock(login: LoginValues): string {
	if (login.locationId && login.clientId) {
		throw new XmlBuildError('Set a location ID or a client ID, not both');
	}
	if (!login.userId || !login.companyId || !login.password) {
		throw new XmlBuildError('User ID, company ID and password are required for login');
	}
	return el('login', [
		textEl('userid', login.userId),
		textEl('companyid', login.companyId),
		textEl('password', login.password),
		login.locationId ? textEl('locationid', login.locationId) : '',
		login.clientId ? textEl('clientid', login.clientId) : '',
	]);
}

/** The auth-login placeholder wins over a session, so a stale session can fall back to login. */
export function fillPlaceholders(xml: string, options: FillPlaceholdersOptions): string {
	if (!options.senderId || !options.senderPassword) {
		throw new XmlBuildError('Sender ID and sender password are required');
	}
	const forceLogin = xml.includes(AUTH_LOGIN_PLACEHOLDER);
	const otherPlaceholder = forceLogin ? AUTH_PLACEHOLDER : AUTH_LOGIN_PLACEHOLDER;
	if (xml.includes(otherPlaceholder)) {
		throw new XmlBuildError('Request has both auth placeholders');
	}
	const auth =
		!forceLogin && options.sessionId
			? textEl('sessionid', options.sessionId)
			: loginBlock(options.login);
	const sender = textEl('senderid', options.senderId) + textEl('password', options.senderPassword);
	const withSender = replaceOnce(xml, SENDER_PLACEHOLDER, sender);
	return replaceOnce(withSender, forceLogin ? AUTH_LOGIN_PLACEHOLDER : AUTH_PLACEHOLDER, auth);
}
