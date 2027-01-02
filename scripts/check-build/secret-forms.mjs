// scripts/check-build/secret-forms.mjs — одне джерело форм секретів (SECURITY-v11 § 4.4): GATE-SECRETS-IN-GIT і GATE-BUNDLE-SECRETS

/** Форми, які означають секрет незалежно від імені змінної: у бандл і в git потрапляє ЗНАЧЕННЯ. @type {ReadonlyArray<readonly [RegExp, string]>} */
export const SECRET_FORMS = [
	[/-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/, 'приватний ключ PEM'],
	[/"type"\s*:\s*"service_account"/, 'JSON службового акаунта'],
	[/\bgh[pousr]_[A-Za-z0-9]{36,}|\bgithub_pat_[A-Za-z0-9_]{60,}/, 'токен GitHub'],
	[/\bxox[abprs]-[A-Za-z0-9-]{10,}/, 'токен Slack'],
	[/\b(?:sk|rk)_live_[A-Za-z0-9]{20,}/, 'секретний ключ Stripe'],
	[/\bAKIA[0-9A-Z]{16}\b/, 'ключ доступу AWS'],
	// Auth-ключ Google: з 28.05.2026 AI Studio видає лише такі, публічним він не буває. Без прапорця g: .test() з ним має стан.
	[/(?<![0-9A-Za-z_.-])AQ\.Ab[0-9A-Za-z_-]{20,}/, 'auth-ключ Google (AQ.)'],
	// Ключі LLM-провайдерів: у скрипті, фікстурі чи .dev.vars під git — так само, як у збірці.
	[/\bgsk_[A-Za-z0-9]{20,}/, 'ключ Groq'],
	[/\bsk-(?:proj-|svcacct-|admin-|or-v1-|ant-)?[A-Za-z0-9_-]{20,}/, 'ключ OpenAI / OpenRouter / Anthropic'],
	[/\bhf_[A-Za-z0-9]{30,}/, 'токен Hugging Face']
];

/**
 * Назви форм секретів, знайдених у тексті.
 * @param {string} text
 * @returns {string[]}
 */
export const secretFormsIn = (text) => SECRET_FORMS.filter(([re]) => re.test(text)).map(([, what]) => what);

/**
 * Ключі Google `AIza…` у тексті. Межа — будь-який символ поза алфавітом ключа: `\b` не бачить ключа з `-` чи `_` на кінці.
 * @param {string} text
 * @returns {string[]}
 */
export const googleKeysIn = (text) =>
	[...text.matchAll(/(?<![0-9A-Za-z_-])AIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])/g)].map((m) => m[0]);
