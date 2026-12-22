/** Started by Playwright (`webServer`): the built app in front of the fake PocketBase, until SIGTERM */
import { buildExists, startApp, startFakePocketBase, stopApp, waitUntilUp } from '../scripts/appli-test'
import { E2E_PORT } from './adresse'

async function main() {
	if (!buildExists()) throw new Error('No build found: run `pnpm build` first')
	const pocketbase = await startFakePocketBase()
	const app = startApp(E2E_PORT, pocketbase.url)

	let stopping = false
	const stop = async (code: number) => {
		if (stopping) return
		stopping = true
		await stopApp(app)
		process.exit(code)
	}
	process.on('SIGTERM', () => stop(0))
	process.on('SIGINT', () => stop(0))
	app.process.on('exit', () => {
		if (stopping) return
		console.error(app.output.slice(-30).join('\n'))
		process.exit(1)
	})

	await waitUntilUp(app)
}

main().catch(error => {
	console.error(error)
	process.exit(1)
})
