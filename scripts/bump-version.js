// scripts/bump-version.js
import fs from "fs";
import { execSync } from "child_process";

try {
    console.log("🔄 Авто-інкремент версії (Svelte + Tauri + Cargo)...");

    // 1. Оновлюємо package.json та отримуємо нову версію
    execSync("npm version patch --no-git-tag-version --force", { stdio: "inherit" });
    const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
    const version = pkg.version;

    // 2. src-tauri/tauri.conf.json: лишаємо `"version": "../package.json"` (TAURI-VERSION-SOURCE).
    //    Переписуємо лише якщо хтось повернув числовий літерал.
    const tauriPath = "src-tauri/tauri.conf.json";
    if (fs.existsSync(tauriPath)) {
        const tauri = JSON.parse(fs.readFileSync(tauriPath, "utf8"));
        if (tauri.version !== "../package.json" || tauri.package) {
            tauri.version = "../package.json";
            delete tauri.package;
            fs.writeFileSync(tauriPath, JSON.stringify(tauri, null, 2));
        }
    }

    // 3. Оновлюємо src-tauri/Cargo.toml (Rust Version) і Cargo.lock без обовʼязкового cargo в PATH.
    const cargoPath = "src-tauri/Cargo.toml";
    if (fs.existsSync(cargoPath)) {
        let cargo = fs.readFileSync(cargoPath, "utf8");
        cargo = cargo.replace(/^version = ".*"/m, `version = "${version}"`);
        fs.writeFileSync(cargoPath, cargo);

        /*
         * СИНХРОНІЗАЦІЯ Cargo.lock без запуску `cargo`.
         *
         * У Windows після `rustup` `cargo` не завжди є в PATH усіх оболонок,
         * тож `Cargo.toml` їхав на нову версію, а `Cargo.lock` лишався на
         * старій і ламав `cargo build --locked` у CI. Версія власного пакета в
         * lock-файлі — це один рядок під `name = "hotpaste"`, і дерево
         * залежностей при її зміні не міняється.
         */
        const cargoLockPath = "src-tauri/Cargo.lock";
        if (fs.existsSync(cargoLockPath)) {
            const lock = fs.readFileSync(cargoLockPath, "utf8");
            const patched = lock.replace(
                /(name = "hotpaste"\r?\nversion = )"[^"]*"/,
                `$1"${version}"`
            );
            if (patched === lock) {
                console.error("❌ У Cargo.lock не знайдено версії пакета hotpaste.");
                process.exit(1);
            }
            fs.writeFileSync(cargoLockPath, patched);
            console.log("✅ Cargo.lock синхронізовано без cargo.");
        }
    }

    // 4. Створюємо маркер для фронтенду в папці public
    fs.writeFileSync("public/app-version.json", JSON.stringify({ 
        version,
        buildTime: new Date().toISOString()
    }, null, 2));

    // 5. Додаємо всі змінені файли до поточного коміту
    const cargoLockPath = "src-tauri/Cargo.lock";
    let addFiles = `package.json package-lock.json ${tauriPath} ${cargoPath} public/app-version.json`;
    if (fs.existsSync(cargoLockPath)) addFiles += ` ${cargoLockPath}`;

    execSync(`git add ${addFiles}`, { stdio: "inherit" });

    console.log(`✅ Версія оновлена до: ${version}`);
} catch (error) {
    console.error("❌ Помилка Bump-версії:", error);
    process.exit(1); // Зупинити коміт при помилці
}
