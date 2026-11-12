import { el, textEl, XmlBuildError } from './writer';

export const SENDER_PLACEHOLDER = '<!--n8n:sender-->';
export const AUTH_PLACEHOLDER = '<!--n8n:auth-->';
export const AUTH_LOGIN_PLACEHOLDER = '<!--n8n:auth-login-->';
/**
 * The login block in an entity: the prefix, the entity ID as hex digits, and `-->`. The hex form
 * cannot end the comment or add markup, and user XML cannot contain `<!--n8n:`.
 */
export const AUTH_LOGIN_ENTITY_PREFIX = '<!--n8n:auth-login-entity:';
const AUTH_LOGIN_ENTITY_PATTERN = /<!--n8n:auth-login-entity:((?:[0-9a-f]{2})+)-->/;

export interface BuildRequestOptions {
	controlId: string;
	uniqueId: boolean;
	transaction?: boolean;
	functions: string[];
	/** Use the login block even when the credential holds a session. */
	forceLogin?: boolean;
	/** Sign in to this entity with the login block. The credential must sign in at the top level. */
	loginEntityId?: string;
}

export function entityLoginPlaceholder(entityId: string): string {
	if (!entityId) throw new XmlBuildError('An entity ID is required');
	return `${AUTH_LOGIN_ENTITY_PREFIX}${Buffer.from(entityId, 'utf8').toString('hex')}-->`;
}

/** True when the request has an auth placeholder that the credential fills. */
export function hasAuthPlaceholder(xml: string): boolean {
	return (
		xml.includes(AUTH_PLACEHOLDER) ||
		xml.includes(AUTH_LOGIN_PLACEHOLDER) ||
		xml.includes(AUTH_LOGIN_ENTITY_PREFIX)
	);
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
	let authentication = options.forceLogin ? AUTH_LOGIN_PLACEHOLDER : AUTH_PLACEHOLDER;
	if (options.loginEntityId !== undefined) {
		authentication = entityLoginPlaceholder(options.loginEntityId);
	}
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

/** The placeholder and the login block of a request that signs in to an entity. */
function entityLogin(xml: string, login: LoginValues): { placeholder: string; auth: string } {
	if (xml.split(AUTH_LOGIN_ENTITY_PREFIX).length !== 2) {
		throw new XmlBuildError('Placeholder for the entity login must appear exactly once');
	}
	if (xml.includes(AUTH_PLACEHOLDER) || xml.includes(AUTH_LOGIN_PLACEHOLDER)) {
		throw new XmlBuildError('Request has more than one auth placeholder');
	}
	const match = AUTH_LOGIN_ENTITY_PATTERN.exec(xml);
	const placeholder = match?.[0] ?? '';
	const entityId = match ? Buffer.from(match[1], 'hex').toString('utf8') : '';
	if (!entityId || entityLoginPlaceholder(entityId) !== placeholder) {
		throw new XmlBuildError('The entity login placeholder is not valid');
	}
	if (login.locationId || login.clientId) {
		throw new XmlBuildError(
			'Only a credential that signs in at the top level can select an entity. Set the Entity Type of the credential to Top Level.',
		);
	}
	return { placeholder, auth: loginBlock({ ...login, locationId: entityId }) };
}

/**
 * The auth-login placeholder wins over a session, so a stale session can fall back to login. The
 * entity login placeholder always uses the login block, with the entity as location ID.
 */
export function fillPlaceholders(xml: string, options: FillPlaceholdersOptions): string {
	if (!options.senderId || !options.senderPassword) {
		throw new XmlBuildError('Sender ID and sender password are required');
	}
	const sender = textEl('senderid', options.senderId) + textEl('password', options.senderPassword);
	if (xml.includes(AUTH_LOGIN_ENTITY_PREFIX)) {
		const { placeholder, auth } = entityLogin(xml, options.login);
		return replaceOnce(replaceOnce(xml, SENDER_PLACEHOLDER, sender), placeholder, auth);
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
	const withSender = replaceOnce(xml, SENDER_PLACEHOLDER, sender);
	return replaceOnce(withSender, forceLogin ? AUTH_LOGIN_PLACEHOLDER : AUTH_PLACEHOLDER, auth);
}
