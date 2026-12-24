/**
 * Service for interacting with PocketBase to store and retrieve ARAM data
 * @module services/PocketBaseService
 */

import { POCKETBASE_CONFIG } from '@/app/config/pocketbase'
import type { ChampionData, MayhemData } from '@/app/lib/types'

interface PocketBaseRecord {
	id: string
	collectionId: string
	collectionName: string
	content: {
		data: ChampionData
		patchVersion?: string
		timestamp: number
		dataRevision?: string
		source?: string
		sourceUpdatedAt?: string
		mayhem?: MayhemData
	}
	created: string
	updated: string
}

interface PocketBaseListResponse {
	page: number
	perPage: number
	totalPages: number
	totalItems: number
	items: PocketBaseRecord[]
}

export interface WikiFetchResult {
	data: ChampionData
	fromCache: boolean
	/** When the data was fetched */
	timestamp: number
	/** Current game patch when the data was fetched (Data Dragon), e.g. "V26.21" */
	patchVersion?: string
	/** Most recent patch in the champions' "changes" fields: the revision of the wiki data */
	dataRevision?: string
	/** Name of the source the data came from ("wiki" or "github-snapshot") */
	source?: string
	/** Last-Modified of the source page, i.e. when the wiki data last changed */
	sourceUpdatedAt?: string
	/** ARAM: Mayhem overrides; kept from the previous refresh when the Mayhem page fails */
	mayhem?: MayhemData
	/** After a refresh: whether PocketBase accepted the write. Not stored. */
	saved?: boolean
}

export class PocketBaseService {
	private static instance: PocketBaseService

	private constructor() {
		console.info('PocketBaseService: Initializing service')
		this.validateConfig()
	}

	public static getInstance(): PocketBaseService {
		if (!PocketBaseService.instance) {
			PocketBaseService.instance = new PocketBaseService()
		}
		return PocketBaseService.instance
	}

	/**
	 * Validate that required configuration is present
	 */
	private validateConfig(): void {
		if (!POCKETBASE_CONFIG.TOKEN) {
			console.warn('PocketBaseService: No token found. Set POCKETBASE_TOKEN or PB_TOKEN in .env')
		}
		if (!POCKETBASE_CONFIG.BASE_URL) {
			throw new Error('PocketBaseService: BASE_URL is required')
		}
	}

	/**
	 * Build the full URL for API requests
	 */
	private getUrl(endpoint: string): string {
		return `${POCKETBASE_CONFIG.BASE_URL}${endpoint}`
	}

	/**
	 * Get request headers with authentication
	 */
	private getHeaders(): HeadersInit {
		return {
			'Content-Type': 'application/json',
			Authorization: POCKETBASE_CONFIG.TOKEN,
		}
	}

	/**
	 * Retrieve the latest ARAM data from PocketBase
	 * @param noCache - If true, bypass Next.js cache
	 * @returns WikiFetchResult or null if not found or not readable
	 */
	public async getData(noCache: boolean = false): Promise<WikiFetchResult | null> {
		return this.readData(noCache).catch(() => null)
	}

	/**
	 * Same as getData, but a failed read throws: null only means that nothing is stored.
	 * To use before a write, which would otherwise replace data nobody has seen.
	 */
	public async readData(noCache: boolean = false): Promise<WikiFetchResult | null> {
		try {
			console.info('PocketBaseService: Fetching data from PocketBase', { noCache })

			const url = this.getUrl(`${POCKETBASE_CONFIG.ENDPOINTS.RECORDS}/${POCKETBASE_CONFIG.RECORD_ID}`)

			const fetchOptions: RequestInit & { next?: { revalidate?: number } } = {
				method: 'GET',
				headers: this.getHeaders(),
			}

			if (noCache) {
				fetchOptions.cache = 'no-store'
			} else {
				fetchOptions.next = { revalidate: 3600 } // Cache for 1 hour
			}

			const response = await fetch(url, fetchOptions)

			if (!response.ok) {
				// PocketBase explains its 404 in JSON; the 404 of a proxy says nothing about the record
				if (response.status === 404 && typeof (await response.json())?.message === 'string') {
					console.info('PocketBaseService: No data found (404)')
					return null
				}
				throw new Error(`HTTP ${response.status}: ${response.statusText}`)
			}

			const record: PocketBaseRecord = await response.json()
			if (record.id !== POCKETBASE_CONFIG.RECORD_ID) {
				throw new Error('The answer is not the expected record')
			}
			if (!record.content?.data) {
				console.info('PocketBaseService: The record is empty')
				return null
			}

			console.info('PocketBaseService: Data retrieved successfully', {
				patchVersion: record.content.patchVersion,
				timestamp: record.content.timestamp,
				championsCount: Object.keys(record.content.data).length,
			})

			return {
				data: record.content.data,
				fromCache: true,
				timestamp: record.content.timestamp,
				patchVersion: record.content.patchVersion,
				dataRevision: record.content.dataRevision,
				source: record.content.source,
				sourceUpdatedAt: record.content.sourceUpdatedAt,
				mayhem: record.content.mayhem,
			}
		} catch (error) {
			console.error('PocketBaseService: Error fetching data:', error)
			// Shown by /api/refresh: no detail here, it is in the log
			throw new Error('PocketBase could not be read', { cause: error })
		}
	}

	/**
	 * Save or update ARAM data in PocketBase
	 * Uses upsert logic: tries to update first, creates if not found
	 * @param result The data to save
	 * @returns True if successful, false otherwise
	 */
	public async saveData(result: WikiFetchResult): Promise<boolean> {
		try {
			console.info('PocketBaseService: Saving data to PocketBase')

			const content = {
				data: result.data,
				patchVersion: result.patchVersion,
				timestamp: result.timestamp,
				dataRevision: result.dataRevision,
				source: result.source,
				sourceUpdatedAt: result.sourceUpdatedAt,
				mayhem: result.mayhem,
			}

			// Try to update first
			const updateUrl = this.getUrl(`${POCKETBASE_CONFIG.ENDPOINTS.RECORDS}/${POCKETBASE_CONFIG.RECORD_ID}`)

			const update = () =>
				fetch(updateUrl, {
					method: 'PATCH',
					headers: this.getHeaders(),
					body: JSON.stringify({ content }),
				})

			const updateResponse = await update()

			if (updateResponse.ok) {
				console.info('PocketBaseService: Data updated successfully')
				return true
			}

			// If update failed with 404, create new record
			if (updateResponse.status === 404) {
				console.info('PocketBaseService: Record not found, creating new one')

				const createUrl = this.getUrl(POCKETBASE_CONFIG.ENDPOINTS.RECORDS)

				const createResponse = await fetch(createUrl, {
					method: 'POST',
					headers: this.getHeaders(),
					body: JSON.stringify({
						id: POCKETBASE_CONFIG.RECORD_ID,
						content,
					}),
				})

				if (await this.isDuplicateId(createResponse)) {
					// Either another refresh has just created the record (expected), or it was there all along and
					// its update rule refuses us, which PocketBase also answers with a 404: a second update tells
					console.info('PocketBaseService: Record already exists, updating it')
					const retryResponse = await update()
					if (!retryResponse.ok) {
						throw new Error(`Update failed: HTTP ${retryResponse.status}, the record exists but cannot be updated`)
					}
					console.info('PocketBaseService: Data updated successfully')
					return true
				}

				if (!createResponse.ok) {
					throw new Error(`Create failed: HTTP ${createResponse.status} ${createResponse.statusText}`)
				}

				console.info('PocketBaseService: Data created successfully')
				return true
			}

			throw new Error(`Update failed: HTTP ${updateResponse.status} ${updateResponse.statusText}`)
		} catch (error) {
			console.error('PocketBaseService: Error saving data:', error)
			return false
		}
	}

	/**
	 * Tell whether PocketBase refused a creation because the id is already taken
	 */
	private async isDuplicateId(response: Response): Promise<boolean> {
		if (response.status !== 400) return false
		const body = await response.json().catch(() => null)
		return Boolean(body?.data?.id)
	}

	/**
	 * Check if PocketBase is accessible
	 * @returns True if healthy, false otherwise
	 */
	public async checkHealth(): Promise<boolean> {
		try {
			const url = this.getUrl(POCKETBASE_CONFIG.ENDPOINTS.HEALTH)

			const response = await fetch(url, {
				method: 'GET',
				headers: this.getHeaders(),
			})

			return response.ok
		} catch (error) {
			console.error('PocketBaseService: Health check failed:', error)
			return false
		}
	}

	/**
	 * List all records in the data collection
	 * Useful for debugging or management
	 * @returns List of all records
	 */
	public async listRecords(): Promise<PocketBaseRecord[]> {
		try {
			const url = this.getUrl(POCKETBASE_CONFIG.ENDPOINTS.RECORDS)

			const response = await fetch(url, {
				method: 'GET',
				headers: this.getHeaders(),
			})

			if (!response.ok) {
				throw new Error(`HTTP ${response.status}: ${response.statusText}`)
			}

			const data: PocketBaseListResponse = await response.json()
			return data.items
		} catch (error) {
			console.error('PocketBaseService: Error listing records:', error)
			return []
		}
	}
}
