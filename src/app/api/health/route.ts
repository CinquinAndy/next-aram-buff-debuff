/**
 * GET /api/health: tells the host that the server is up and answers.
 * Read by the host's health check (a new container that does not answer never replaces the old one)
 * and by the smoke test. Reads nothing, neither PocketBase nor the wiki: a slow or failing source
 * must not take a working container out of service. Returns no detail about the server.
 * @module api/health
 */

import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

export function GET() {
	return NextResponse.json({ status: 'ok' }, { headers: { 'cache-control': 'no-store' } })
}
