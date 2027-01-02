import { defineConfig, mergeConfig } from 'vitest/config'
import viteConfig from './vite.config.ts'

export default defineConfig((configEnv) =>
	mergeConfig(
		typeof viteConfig === 'function' ? viteConfig(configEnv) : viteConfig,
		defineConfig({
			test: {
				include: ['src/**/*.test.ts'],
				setupFiles: ['src/storage-prefix.setup.ts'],
				// Під паралельним навантаженням інваріанти й динамічні імпорти
				// можуть не вкладатися в типові 5 с (selection_criteria v11).
				testTimeout: 20_000
			}
		})
	)
)
