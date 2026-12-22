/**
 * The Tauri CLI refuses to build when an npm package and its crate are not on the same major.minor
 * (`check_mismatched_packages` in tauri-cli). `pnpm tauri build` only runs for a release, so without this
 * test a pull request that moves one side only stays green until then. Pairs: the ones the CLI compares.
 */
import { describe, expect, it } from 'vitest'
import cargoLock from '../Cargo.lock?raw'
import { dependencies } from '../package.json'

const npm: Record<string, string> = dependencies

const majorMinor = (version?: string) => version?.match(/^\d+\.\d+/)?.[0]
const crateVersion = (name: string) => cargoLock.match(new RegExp(`name = "${name}"\\nversion = "([^"]+)"`))?.[1]

describe('Tauri versions', () => {
	it.each([
		['@tauri-apps/api', 'tauri'],
		['@tauri-apps/plugin-process', 'tauri-plugin-process'],
		['@tauri-apps/plugin-updater', 'tauri-plugin-updater'],
	])('%s and the crate %s are on the same major.minor', (npmName, crateName) => {
		const crate = majorMinor(crateVersion(crateName))
		expect(crate).toBeDefined()
		expect(majorMinor(npm[npmName])).toBe(crate)
	})
})
