<script lang="ts">
    import { onDestroy, onMount } from 'svelte';
    import { useRegisterSW } from 'virtual:pwa-register/svelte';
    import { isTauri } from '../../utils/runtime';
    import { logService } from '../../services/logService.svelte';
    import { sessionStore } from '../../services/sessionStore';
    import { CHECK_EVERY_MS, createUpdateSchedule } from '../../services/updateCheck';
    import { RefreshCw, X } from '@lucide/svelte';

    /**
     * ПРОПОЗИЦІЯ ОНОВИТИСЯ — саме пропозиція, а не оновлення.
     *
     * Воркер зареєстрований із `registerType: 'prompt'`: новий стоїть у
     * `waiting` і не чіпає відкриту вкладку, доки людина не погодиться. Для
     * цього застосунку це важить більше, ніж деінде — у роботі відкрита тека з
     * файлами, і перезавантаження посеред редагування сніпета це втрачений
     * текст.
     *
     * Якщо ця панель колись перестане з'являтися — дивитися треба не сюди, а в
     * `vite.config.ts`: при `skipWaiting` воркер не чекає ніколи, тож
     * `needRefresh` не стає `true` жодного разу, і готовий UI стає мертвим
     * кодом. Саме в такому стані тут і був `UpdateModal`: він живився окремим
     * опитуванням `app-version.json` і про воркер не знав нічого.
     *
     * ## Чому не у вікні застосунку
     *
     * У Tauri service worker шкідливий: він закешує вшиту в exe оболонку й
     * віддаватиме її після того, як оновлювач поставить нову версію. Тобто
     * застосунок оновився б, а показував би стару збірку — і полагодити це
     * можна було б лише через DevTools, яких у людини немає.
     *
     * Тому реєстрація умовна, і саме тому `injectRegister` у конфігу
     * вимкнений: вбудована реєстрація вмикається безумовно й місця для умови
     * не лишає.
     *
     * ## Чому питаємо самі
     *
     * Браузер перевіряє воркер лише на НАВІГАЦІЇ, а цей застосунок тримають
     * відкритим годинами й не перезавантажують. Без цих трьох підписок
     * пропозиція не з'явилася б до наступного відкриття вкладки.
     *
     * Повернення до вкладки піднімає І `visibilitychange`, І `focus`, тож без
     * спільного проміжку одне переключення вікна дає два запити поспіль.
     */

    let timer: ReturnType<typeof setInterval> | null = null;
    let unwatch: (() => void) | null = null;

    const { needRefresh, updateServiceWorker } = useRegisterSW({
        // Єдина умова: у вікні застосунку воркера не реєструємо взагалі.
        immediate: !isTauri(),
        onRegisteredSW(_url, registration) {
            if (!registration) return;

            /*
             * Сам РОЗКЛАД живе в `updateCheck.ts`, і винесений він не заради
             * охайності: доти три змінні й умова проміжку сиділи тут, у
             * замиканні, тобто перевірити їх можна було лише змонтувавши
             * компонент і зареєструвавши справжній воркер. Правило «повернення
             * до вікна піднімає ДВІ події» неочевидне рівно настільки, щоб його
             * спростили при наступній правці — а ламається воно тихо.
             */
            const schedule = createUpdateSchedule({
                now: () => Date.now(),
                online: () => navigator.onLine !== false,
                // Мережа впала — це не подія для людини: пропозиція просто не
                // з'явиться, а наступний тік спробує знову.
                update: () => void registration.update().catch(() => {})
            });

            timer = setInterval(() => schedule.tick(), CHECK_EVERY_MS);

            const onReturn = () => {
                if (document.visibilityState === 'visible') schedule.tick();
            };
            document.addEventListener('visibilitychange', onReturn);
            window.addEventListener('focus', onReturn);
            unwatch = () => {
                document.removeEventListener('visibilitychange', onReturn);
                window.removeEventListener('focus', onReturn);
            };
        },
        onRegisterError(error) {
            logService.error('PWA', `Service worker registration failed: ${error}`);
        }
    });

    // У вікні застосунку (Tauri) потрібно не лише не реєструвати новий SW,
    // а й прибрати старий, якщо він залишився в EBWebView від попередніх версій:
    // інакше застосунок мовчки віддає закешовану стару оболонку.
    onMount(() => {
        if (!isTauri()) return;
        void (async () => {
            try {
                const hadController = !!navigator.serviceWorker?.controller;
                let removedAny = false;

                if ('serviceWorker' in navigator) {
                    const registrations = await navigator.serviceWorker.getRegistrations();
                    for (const reg of registrations) {
                        const unregistered = await reg.unregister();
                        if (unregistered) removedAny = true;
                    }
                }

                if ('caches' in window) {
                    const keys = await caches.keys();
                    for (const key of keys) {
                        const deleted = await caches.delete(key);
                        if (deleted) removedAny = true;
                    }
                }

                if (removedAny) {
                    logService.info('PWA', 'Cleared legacy service worker / caches in Tauri shell');
                }

                if (hadController && removedAny) {
                    const flag = 'sw_purged';
                    if (sessionStore.get(flag) !== '1') {
                        sessionStore.set(flag, '1');
                        window.location.reload();
                    }
                }
            } catch (error) {
                logService.warn('PWA', `Failed to clear legacy service worker: ${error}`);
            }
        })();
    });

    onDestroy(() => {
        if (timer !== null) clearInterval(timer);
        timer = null;
        unwatch?.();
        unwatch = null;
    });
</script>

{#if $needRefresh}
    <div class="reload" role="status" data-testid="reload-prompt">
        <span class="text">Готова нова версія інтерфейсу.</span>
        <div class="buttons">
            <button
                type="button"
                class="apply"
                onclick={() => updateServiceWorker(true)}
                data-testid="btn-reload-apply"
            >
                <RefreshCw size={16} />
                Оновити
            </button>
            <button
                type="button"
                class="later"
                onclick={() => needRefresh.set(false)}
                data-testid="btn-reload-later"
            >
                <X size={16} />
                Пізніше
            </button>
        </div>
    </div>
{/if}

<style>
    .reload {
        position: fixed;
        inset-inline: 16px;
        bottom: calc(16px + env(safe-area-inset-bottom));
        z-index: 9999;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: center;
        gap: 12px;
        max-width: 480px;
        margin-inline: auto;
        padding: 14px 18px;
        border: 1px solid var(--border-color, #333);
        border-radius: 14px;
        background: var(--bg-elevated, #1a1a1a);
        color: var(--text-primary, #eee);
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
    }

    .text {
        font-size: 0.9rem;
    }

    .buttons {
        display: flex;
        gap: 8px;
    }

    button {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        border: none;
        border-radius: 10px;
        padding: 8px 14px;
        font-size: 0.85rem;
        font-weight: 600;
        cursor: pointer;
    }

    .apply {
        background: #1d6fb8;
        color: #fff;
    }

    .apply:hover {
        background: #175c9b;
    }

    .later {
        background: transparent;
        color: var(--text-secondary, #888);
    }

    .later:hover {
        color: var(--text-primary, #ccc);
    }
</style>
