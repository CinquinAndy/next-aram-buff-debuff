import { Suspense } from 'react'
import AramGrid from '@/app/components/AramStats'
import { fetchPageData, type PageData } from '@/app/lib/actions'

// Force dynamic rendering to get fresh data
export const dynamic = 'force-dynamic'

/** The visitor can do nothing about it: no detail here, it goes to the server log */
function DataUnavailable() {
	return (
		<div className="p-8 max-w-2xl mx-auto">
			<div className="bg-blue-50 border border-blue-200 rounded-lg p-6">
				{/* The smoke test recognises a broken page by this title */}
				<h2 className="text-xl font-bold text-blue-800 mb-3">No Data Available</h2>
				<p className="text-blue-700">
					The champion data cannot be loaded right now. Please try again in a few minutes.
				</p>
			</div>
		</div>
	)
}

async function ChampionDataFetcher() {
	let pageData: PageData
	try {
		pageData = await fetchPageData()
	} catch (error) {
		console.error('Page: champion data unavailable', error)
		return <DataUnavailable />
	}
	const { champions, patchInfos, mayhem } = pageData
	return <AramGrid championsData={champions} patchInfos={patchInfos} mayhem={mayhem} />
}

export default async function Page() {
	return (
		<Suspense>
			<ChampionDataFetcher />
		</Suspense>
	)
}
