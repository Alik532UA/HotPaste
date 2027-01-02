/**
 * ПЕРЕВІРКИ НАД `dist/`, А НЕ НАД ДЖЕРЕЛАМИ.
 *
 * Запускати після `npm run build`: `node scripts/check-build.mjs`.
 *
 * Усе, що тут перевіряється, у `src/` не видно в принципі. Маніфест і service
 * worker генерує плагін зі свого конфігу, і головні тутешні дефекти — це коли
 * плагін зробив НЕ ТЕ, що написано в наміри:
 *
 *  * `skipWaiting()` БЕЗУМОВНИЙ у воркері. Прапорець приходить із конфігу
 *    плагіна, а не з нашого коду, тож джерела виглядають правильно. А наслідок
 *    важкий: новий воркер забирає відкриту вкладку під себе й прибирає старі
 *    чанки з передкешу — сторінка, яка тримає їхні адреси, падає на першому ж
 *    лінивому імпорті. Тут це ще й робить мертвим готовий `ReloadPrompt`:
 *    `needRefresh` не стає `true` ЖОДНОГО разу, бо воркер не чекає ніколи;
 *
 *  * іконки, названі в маніфесті, у збірці відсутні. Маніфест із адресою, за
 *    якою 404, не ламає сайт — він ламає лише встановлення, і браузер про це
 *    мовчить;
 *
 *  * адреси в маніфесті розійшлися з `base`.
 *
 * Жодне з трьох не дає видимого симптому на відкритій сторінці.
 */
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { loadEnv } from 'vite';
import { googleKeysIn, secretFormsIn } from './check-build/secret-forms.mjs';

const DIST = 'dist';
let failures = 0;
let checks = 0;

/** @param {string} name @param {boolean} ok @param {string} why */
function check(name, ok, why) {
	checks += 1;
	if (ok) return;
	failures += 1;
	console.error(`FAIL  ${name}\n      ${why}`);
}

if (!existsSync(DIST)) {
	console.error('dist/ немає — спершу `npm run build`, інакше перевіряти нема чого.');
	process.exit(2);
}

const read = (file) => readFileSync(join(DIST, file), 'utf8');

const appEnvironment =
	process.env.VITE_ENV ?? loadEnv('production', process.cwd(), '').VITE_ENV ?? 'prod';
const storagePrefix =
	appEnvironment === 'prod'
		? 'hotpaste_'
		: `hotpaste-${appEnvironment}_`;

const storagePrefixMeta = /<meta name="storage-prefix" content="([^"]+)"/.exec(
	read('index.html')
);
check(
	'оболонка має префікс поточного середовища',
	storagePrefixMeta?.[1] === storagePrefix,
	`у зібраному index.html має бути префікс ${storagePrefix}, отримано ${storagePrefixMeta?.[1]}`
);

// ─── Service worker ──────────────────────────────────────────────────────────

check('воркер зібраний', existsSync(join(DIST, 'sw.js')), 'файл sw.js у dist/ відсутній');
check('чеклист поза sitemap (десктоп профіль BETA-CHECKLIST § 5.5)', !existsSync(join(DIST, 'sitemap.xml')), 'sitemap.xml не мусить генеруватися');

const sw = read('sw.js');
check(
	'Workbox кеші мають префікс поточного середовища',
	sw.includes(`setCacheNameDetails({prefix:"${storagePrefix}"})`),
	`у зібраному sw.js Workbox має використовувати cacheId ${storagePrefix}`
);

/*
 * `skipWaiting()` У ВІДПОВІДЬ НА ПОВІДОМЛЕННЯ — це не те саме, що безумовний.
 *
 * Перший потрібен: саме ним `updateServiceWorker(true)` застосовує оновлення,
 * коли людина натиснула кнопку. Другий означає, що рішення ухвалює воркер.
 *
 * Тому перевіряється не наявність виклику, а те, що ПОЗА обробником
 * повідомлення його немає.
 */
const swWithoutMessageHandler = sw.replace(
	/self\.addEventListener\("message"[\s\S]{0,200}?skipWaiting\(\)\}?\)?/g,
	''
);
check(
	'воркер не забирає відкриту вкладку',
	!/skipWaiting\(\)/.test(swWithoutMessageHandler),
	'у зібраному sw.js є безумовний skipWaiting(): новий воркер перехопить ' +
		'відкриту сторінку, а ReloadPrompt стане мертвим кодом — needRefresh не ' +
		'стане true жодного разу'
);

check(
	'воркер слухає SKIP_WAITING',
	/SKIP_WAITING/.test(sw),
	'без цього обробника кнопка «Оновити» не має чим застосувати оновлення: ' +
		'новий воркер лишиться в waiting назавжди'
);

// ─── Маніфест ────────────────────────────────────────────────────────────────

check(
	'маніфест зібраний',
	existsSync(join(DIST, 'manifest.webmanifest')),
	'manifest.webmanifest у dist/ відсутній — застосунок не встановиться'
);

const manifest = JSON.parse(read('manifest.webmanifest'));

/*
 * Відносні адреси, бо `base: './'`. Зашитий `/HotPaste/` (як було) обіцяє одну
 * адресу, а сторінка віддається з іншої: встановлений застосунок відкривається
 * на чужому шляху.
 */
for (const field of ['scope', 'start_url', 'id']) {
	check(
		`маніфест: ${field} відносний`,
		manifest[field] === './',
		`${field} = ${JSON.stringify(manifest[field])}; при base './' тут має бути './', ` +
			'інакше маніфест обіцяє адресу, з якої сторінка не віддається'
	);
}

const icons = manifest.icons ?? [];
check('маніфест називає іконки', icons.length > 0, 'без іконок застосунок не встановлюється');

/*
 * Растр обов'язковий. Один лише SVG браузери для встановлення приймають не
 * скрізь, а в списку застосунків система показує саме растр.
 */
check(
	'серед іконок є растр не менше 192px',
	icons.some((icon) => {
		const size = Number.parseInt(String(icon.sizes).split('x')[0], 10);
		return icon.type === 'image/png' && size >= 192;
	}),
	'у маніфесті немає PNG від 192px: саме його система бере в список застосунків'
);

for (const icon of icons) {
	check(
		`іконка ${icon.src} існує`,
		existsSync(join(DIST, icon.src)),
		'маніфест називає файл, якого у збірці немає. Сайт від цього не ламається — ' +
			'ламається лише встановлення, і браузер про це мовчить'
	);
}

/*
 * `maskable` — обіцянка про поле безпеки по краях малюнка. Якщо його немає,
 * система обріже іконку по колу, і це гірше за відсутність обіцянки: без неї
 * вона додасть поле сама.
 */
check(
	'maskable не заявлений без підготовленої іконки',
	!icons.some((icon) => String(icon.purpose ?? '').includes('maskable')),
	'заявлено purpose: maskable. Якщо іконку справді підготували з полем безпеки — ' +
		'приберіть цю перевірку разом із комітом, у якому з\'явився файл'
);

// ─── Оболонка ────────────────────────────────────────────────────────────────

const html = read('index.html');

check(
	'оболонка посилається на маніфест',
	/rel="manifest"/.test(html),
	'у index.html немає <link rel="manifest">: маніфест зібрався й нікому не потрібен'
);

check(
	'версія доступна з мережі',
	existsSync(join(DIST, 'app-version.json')),
	'app-version.json відсутній — запасний шлях перевірки оновлень не має що читати'
);

// ─── Політика безпеки вмісту ─────────────────────────────────────────────────

const cspMatch = /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html);

check(
	'політика безпеки є в оболонці',
	cspMatch !== null,
	'у зібраному index.html немає CSP. Для застосунку, який показує вміст чужих ' +
		'файлів і вміє запускати програми, це означає: один пропущений рядок у ' +
		'санітизації розмітки стає виконанням коду з доступом до IPC'
);

const csp = cspMatch?.[1] ?? '';

check(
	'інлайн дозволений лише хешем',
	!/script-src[^;]*'unsafe-inline'/.test(csp),
	"у script-src з'явився 'unsafe-inline' — політика перестала стримувати саме те, " +
		'заради чого існує'
);

/*
 * ХЕШ ЗВІРЯЄТЬСЯ З ФАКТИЧНИМ СКРИПТОМ, а не перевіряється на наявність.
 *
 * Хеш, що розійшовся з текстом, блокує скрипт МОВЧКИ: сторінка малюється,
 * просто тема не встигає виставитися до першого кадру, і видно це як мигання.
 * Наявність рядка `sha256-` про це не сказала б нічого.
 *
 * Нормалізація до LF обов'язкова: розбір HTML замінює CRLF і одиночний CR на
 * LF ще до появи DOM, і хешує браузер уже нормалізований вузол.
 */
const inlineScripts = [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)];
check(
	'інлайн-скрипт у збірці є',
	inlineScripts.length > 0,
	'інлайн-скриптів не знайдено — перевірка хешів нижче порівнювала б порожнечу'
);

for (const [, body] of inlineScripts) {
	const hash = createHash('sha256').update(body.replace(/\r\n?/g, '\n')).digest('base64');
	check(
		`хеш інлайн-скрипта в політиці (sha256-${hash.slice(0, 12)}…)`,
		csp.includes(`'sha256-${hash}'`),
		'хеш розійшовся з текстом скрипта: політика заблокує його МОВЧКИ — сторінка ' +
			'намалюється, просто тема не виставиться до першого кадру'
	);
}

/*
 * IPC у Tauri 2 — звичайний мережевий запит, тобто він підпадає під
 * `connect-src`. Без цих адрес усе виглядає справним: вікно відкривається,
 * кнопки на місці й не роблять нічого, а в консолі лежить порушення політики.
 */
check(
	'політика знає про IPC застосунку',
	/connect-src[^;]*ipc:/.test(csp) && /connect-src[^;]*ipc\.localhost/.test(csp),
	'у connect-src немає ipc: / http://ipc.localhost — у вікні застосунку жоден ' +
		'виклик команди не пройде, і жодного видимого повідомлення про це не буде'
);

// ─── Інлайнові обробники та секрети у бандлі (SECURITY-v11 § 16) ────────────

const walkDist = (dir, out = []) => {
	for (const name of readdirSync(dir)) {
		const p = join(dir, name);
		if (statSync(p).isDirectory()) walkDist(p, out);
		else out.push(p);
	}
	return out;
};

const distFiles = walkDist(DIST);
const htmlPages = distFiles.filter((f) => f.endsWith('.html'));
check('GATE-INLINE-HANDLERS canary: знайдено .html', htmlPages.length > 0, 'у dist/ немає .html');

const ATTR_SRC = String.raw`\s+([^\s=/>]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?`;
const TAG = new RegExp(String.raw`<[a-zA-Z][^\s/>]*((?:${ATTR_SRC})*)\s*/?>`, 'g');
const ATTR = new RegExp(ATTR_SRC, 'g');
const RAW_TEXT = /(<(script|style)\b[^>]*>)[\s\S]*?(<\/\2\s*>)/gi;

const inlineHandlerHits = [];
for (const file of htmlPages) {
	const cleaned = readFileSync(file, 'utf8').replace(RAW_TEXT, '$1$3');
	for (const [, attrs = ''] of cleaned.matchAll(TAG)) {
		for (const [, name = ''] of attrs.matchAll(ATTR)) {
			if (/^on[a-z]+$/i.test(name)) inlineHandlerHits.push(`${file}: ${name}`);
		}
	}
}
check(
	'GATE-INLINE-HANDLERS: немає інлайнових обробників on…',
	inlineHandlerHits.length === 0,
	inlineHandlerHits.join('\n')
);

const textDistFiles = distFiles.filter((f) => !readFileSync(f).subarray(0, 8000).includes(0));
check('GATE-BUNDLE-SECRETS canary: знайдено текстові файли', textDistFiles.length > 0, 'dist/ порожній');

const bundleSecretHits = [];
for (const file of textDistFiles) {
	const text = readFileSync(file, 'utf8');
	for (const what of secretFormsIn(text)) bundleSecretHits.push(`${file}: ${what}`);
	for (const key of googleKeysIn(text))
		bundleSecretHits.push(`${file}: ключ Google ${key.slice(0, 8)}… поза переліком публічних`);
}
check(
	'GATE-BUNDLE-SECRETS: немає секретів у збірці',
	bundleSecretHits.length === 0,
	bundleSecretHits.join('\n')
);

console.log(`check:build: ${checks} перевірок, невдач ${failures}`);
process.exit(failures > 0 ? 1 : 0);
