import { DEFAULT_CONFIG, type AppConfig } from "../types";

/**
 * Reads a saved config on top of the defaults and moves it to Zakon once.
 *
 * Only a slot that still holds the old default is moved: any other font was
 * picked by hand. The stored `fontsVersion` keeps a later return to e-Ukraine
 * or Arsenal from being undone on the next start.
 */
export function restoreConfig(saved: Partial<AppConfig>): AppConfig {
  const config: AppConfig = { ...DEFAULT_CONFIG, ...saved };
  if (saved.fontsVersion === undefined) {
    if (config.fontFamily === "e-Ukraine")
      config.fontFamily = DEFAULT_CONFIG.fontFamily;
    if (config.fontMd === "Arsenal") config.fontMd = DEFAULT_CONFIG.fontMd;
  }
  return config;
}
