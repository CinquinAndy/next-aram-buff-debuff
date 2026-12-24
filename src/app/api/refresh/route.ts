/**
 * API route to manually refresh ARAM data from the wiki
 * This is the ONLY endpoint that triggers wiki scraping
 * All other routes read from PocketBase cache
 * @module api/refresh
 */

import { NextResponse } from 'next/server'
import { checkRefreshAuth } from '@/app/lib/refreshAuth'
import { PocketBaseService } from '@/app/services/PocketBaseService'
import { WikiDataService } from '@/app/services/WikiDataService'

export async function POST(request: Request) {
	try {
		console.info('API: Refresh data endpoint called')

		// Closed when REFRESH_SECRET is missing: an unset variable must not open the scrape to everyone
		const auth = checkRefreshAuth(request.headers.get('authorization'), process.env.REFRESH_SECRET)
		if (auth === 'not-configured') {
			console.error('API: Refresh refused, REFRESH_SECRET is not set')
			return NextResponse.json({ error: 'Refresh is not configured' }, { status: 503 })
		}
		if (auth === 'unauthorized') {
			console.warn('API: Unauthorized refresh attempt')
			return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
		}

		// Check current data age before refreshing
		const pbService = PocketBaseService.getInstance()
		const existingData = await pbService.getData()

		if (existingData) {
			const age = Date.now() - existingData.timestamp
			const ageInHours = Math.floor(age / (1000 * 60 * 60))
			const TWENTY_FOUR_HOURS = 24 * 60 * 60 * 1000

			console.info('API: Current data age', {
				age,
				ageInHours,
				isOlderThan24h: age > TWENTY_FOUR_HOURS,
				patchVersion: existingData.patchVersion,
			})
		} else {
			console.info('API: No existing data found, first refresh')
		}

		// Force refresh the data
		const wikiService = WikiDataService.getInstance()
		const result = await wikiService.getData({ forceRefresh: true })

		const summary = {
			patchVersion: result.patchVersion,
			dataRevision: result.dataRevision,
			source: result.source,
			timestamp: result.timestamp,
			championsCount: Object.keys(result.data).length,
		}

		if (result.fromCache) {
			// Every source failed or was rejected: the stored data was kept as is
			console.warn('API: Refresh failed, stored data kept', summary)
			return NextResponse.json(
				{ success: false, error: 'No source gave valid data, stored data kept', data: summary },
				{ status: 502 }
			)
		}

		if (!result.saved) {
			// The sources answered but nothing was stored: the site keeps showing the old data
			console.error('API: Refresh failed, PocketBase did not save the data', summary)
			return NextResponse.json(
				{ success: false, error: 'PocketBase did not save the data, see the server logs', data: summary },
				{ status: 502 }
			)
		}

		console.info('API: Data refreshed successfully', summary)

		return NextResponse.json({
			success: true,
			message: 'Data refreshed successfully',
			data: summary,
		})
	} catch (error) {
		console.error('API: Error refreshing data:', error)

		return NextResponse.json(
			{
				success: false,
				error: error instanceof Error ? error.message : 'Unknown error',
			},
			{ status: 500 }
		)
	}
}

export async function GET() {
	return NextResponse.json({
		message: 'Use POST method to refresh data',
		usage: {
			method: 'POST',
			headers: {
				authorization: 'Bearer REFRESH_SECRET (required)',
			},
		},
	})
}
