// Our photos, from Cloudflare R2 (binding IMAGES, see wrangler.jsonc).
// A photo that isn't in R2 yet is copied there on its first request: from
// Cloudinary's API (the account's delivery is blocked, its files may still be
// downloadable), from its public address in case delivery works again, or
// from the original source saved with a tour photo (Wikimedia Commons…).
// Cloudflare's edge then keeps it (src/cloudflare/worker.ts).
import { NextResponse, type NextRequest } from 'next/server'
import { db, mongoCollection, T } from '@/lib/db'
import { GEO_CONTENT } from '@/lib/geo'

export const dynamic = 'force-dynamic'

type R2 = {
	get(key: string): Promise<{ body: ReadableStream; httpMetadata?: { contentType?: string } } | null>
	put(key: string, value: ArrayBuffer, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>
}
const bucket = () => (globalThis as { __travsusImages?: R2 }).__travsusImages

const LONG = 'public, max-age=31536000, immutable'
const TYPES: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', svg: 'image/svg+xml' }
const typeOf = (key: string) => TYPES[key.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream'
// Photos copied from their source are kept at most this wide (Wikimedia originals can be 20 MB)
const MAX_WIDTH = 2000
const UA = 'TravsusImageCopy/1.0 (https://www.travsus.com)'

function cloudinarySettings() {
	const url = process.env.CLOUDINARY_URL?.match(/^cloudinary:\/\/([^:]+):([^@]+)@(.+)$/)
	return {
		cloud: process.env.CLOUDINARY_CLOUD_NAME || url?.[3] || 'travsus',
		key: process.env.CLOUDINARY_API_KEY || url?.[1] || '',
		secret: process.env.CLOUDINARY_API_SECRET || url?.[2] || '',
	}
}

async function sha1Hex(text: string) {
	const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(text))
	return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function get(url: string): Promise<{ bytes: ArrayBuffer; type: string } | null> {
	try {
		const res = await fetch(url, { headers: { 'User-Agent': UA } })
		if (!res.ok) return null
		const type = res.headers.get('content-type') ?? ''
		if (!type.startsWith('image/') && !type.includes('octet-stream')) return null
		const bytes = await res.arrayBuffer()
		return bytes.byteLength > 0 ? { bytes, type: type.startsWith('image/') ? type.split(';')[0] : '' } : null
	} catch {
		return null
	}
}

/** Cloudinary's signed download, which comes from its API, not from the blocked delivery */
async function fromCloudinaryApi(key: string) {
	const { cloud, key: apiKey, secret } = cloudinarySettings()
	if (!apiKey || !secret) return null
	const dot = key.lastIndexOf('.')
	const publicId = dot > 0 ? key.slice(0, dot) : key
	const format = dot > 0 ? key.slice(dot + 1) : 'jpg'
	const timestamp = Math.floor(Date.now() / 1000)
	const signature = await sha1Hex(`format=${format}&public_id=${publicId}&timestamp=${timestamp}${secret}`)
	const query = new URLSearchParams({ public_id: publicId, format, timestamp: String(timestamp), api_key: apiKey, signature })
	return get(`https://api.cloudinary.com/v1_1/${cloud}/image/download?${query}`)
}

/** A photo of the city a tour starts in, for tour photos whose original is lost */
async function fromStartCity(addressId: string) {
	try {
		const { data: address }: { data: any } = await db.from(T.addresses).select('*').eq('id', addressId).maybeSingle()
		const city = String(address?.city ?? '').trim()
		if (!city) return null
		const country = String(address?.country ?? '').trim()
		return (country ? await fromWikipedia(`${city}, ${country}`) : null) ?? fromWikipedia(city)
	} catch {
		return null
	}
}

/** The original source saved with a tour photo, at most MAX_WIDTH wide when it is on Wikimedia */
async function fromSource(key: string) {
	const dot = key.lastIndexOf('.')
	const publicId = dot > 0 ? key.slice(0, dot) : key
	try {
		const tours = await mongoCollection('tours')
		const tour = await tours.findOne({ $or: [{ 'images.public_id': publicId }, { 'images.url': { $regex: key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$' } }] }, { projection: { images: 1, startAddressId: 1 } })
		const image = (tour?.images ?? []).find((i: any) => i?.public_id === publicId || String(i?.url ?? '').endsWith(key))
		// A photo saved without its source: show another photo of the same tour instead
		const withSource = /^https:\/\//.test(String(image?.source ?? '')) ? image : (tour?.images ?? []).find((i: any) => /^https:\/\//.test(String(i?.source ?? '')))
		const source = String(withSource?.source ?? '')
		if (!source) return tour?.startAddressId ? fromStartCity(String(tour.startAddressId)) : null
		const commons = source.match(/(?:commons\.wikimedia\.org\/wiki\/(?:File:|Special:FilePath\/)|upload\.wikimedia\.org\/wikipedia\/commons\/(?:thumb\/)?[0-9a-f]\/[0-9a-f]{2}\/)([^/?#]+)/)
		if (commons) return (await get(`https://commons.wikimedia.org/wiki/Special:FilePath/${commons[1]}?width=${MAX_WIDTH}`)) ?? get(source)
		return get(source)
	} catch {
		return null
	}
}

// Site photos that only ever lived in Cloudinary: a copy kept in the repo
// (public/), or a Wikipedia article whose main photo shows the same subject.
const IN_REPO: Record<string, string> = {
	'prado_nhgpvq.png': '/images/transports/prado.png',
	'vito_et5qqd.png': '/images/transports/vito.png',
	'mini-bus_gwoprr.png': '/images/transports/mercedes-minivan.png',
}
// Site photos: the Unsplash originals noted in src/lib/photos.ts
const UNSPLASH: Record<string, string> = {
	'site/hero.jpg': 'photo-1520880867055-1e30d1cb001c',
	'site/bookNow.jpg': 'photo-1529333166437-7750a6dd5a70',
	'site/referral.jpg': 'photo-1622352496174-9e1d969b1945',
	'site/sahara.jpg': 'photo-1697723831958-63bbdbe09962',
	'site/hiking.jpg': 'photo-1539635278303-d4002c07eae3',
	'site/sunsetHug.jpg': 'photo-1511632765486-a01980e01a18',
	'site/laughing.jpg': 'photo-1511988617509-a57c8a288659',
	'site/impact.jpg': 'photo-1542601906990-b4d3fb778b09',
}
const ARTICLE: Record<string, string> = {
	'cd9mmcnidncyxahuwsor.jpg': 'Erg Chebbi',
	'ljj21rdgiuzarfl9sp6u.webp': 'Erg Chebbi',
	'brandmoment2_size-desktop_zcojix.jpg': 'Chefchaouen',
	'mejor-agencia-para-viajar-a-marruecos.jpg_o2n7pl.png': 'Erg Chebbi',
}

const commonsFile = (source: string) => source.match(/\/commons\/(?:thumb\/)?[0-9a-f]\/[0-9a-f]{2}\/([^/?#]+)/)?.[1]

/** A Wikimedia Commons photo, 1280 wide (a size Wikimedia always serves) */
async function fromCommons(source: string) {
	if (!source.startsWith('https://')) return null
	const file = commonsFile(source)
	return (file ? await get(`https://commons.wikimedia.org/wiki/Special:FilePath/${file}?width=1280`) : null) ?? get(source)
}

/** The main photo of a Wikipedia article (none for a disambiguation page) */
async function articlePhoto(title: string): Promise<string | null> {
	try {
		const res = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`, { headers: { 'User-Agent': UA } })
		if (!res.ok) return null
		const page: any = await res.json()
		return page?.type === 'standard' && page?.originalimage?.source ? String(page.originalimage.source) : null
	} catch {
		return null
	}
}

async function fromWikipedia(title: string) {
	const source = await articlePhoto(title)
	return source ? fromCommons(source) : null
}

/** Wikipedia articles near a point, nearest first, with their main photo */
async function nearbyPhotos(lat: number, lng: number): Promise<{ title: string; source: string }[]> {
	try {
		const query = new URLSearchParams({ action: 'query', format: 'json', generator: 'geosearch', ggscoord: `${lat}|${lng}`, ggsradius: '10000', ggslimit: '20', prop: 'pageimages', piprop: 'original' })
		const res = await fetch(`https://en.wikipedia.org/w/api.php?${query}`, { headers: { 'User-Agent': UA } })
		if (!res.ok) return []
		const pages: any[] = Object.values((await res.json())?.query?.pages ?? {})
		return pages
			.filter((p) => p?.original?.source)
			.sort((a, b) => a.index - b.index)
			.map((p) => ({ title: String(p.title), source: String(p.original.source) }))
	} catch {
		return []
	}
}

const GEO_TABLE = { cities: T.cities, countries: T.countries, places: T.places } as const
const NAME_TYPES: Record<string, string[]> = { cities: ['city', 'name'], countries: ['country', 'name'], places: ['name', 'place'] }

/** City, country and place photos: the Wikipedia photo of that place, found by its English name and map position */
async function fromGeo(key: string) {
	const match = key.match(/^(cities|countries|places)\/(?:city|country|place)_([0-9a-f]{24})\./)
	if (!match) return null
	const kind = match[1] as keyof typeof GEO_TABLE
	try {
		const { data: row }: { data: any } = await db.from(GEO_TABLE[kind]).select(`*, ${GEO_CONTENT}`).eq('id', match[2]).maybeSingle()
		const texts: any[] = (row?.content?.translations ?? []).filter((t: any) => NAME_TYPES[kind].includes(t.type))
		const name = String((texts.find((t) => t.language === 'en-US') ?? texts[0] ?? {}).text ?? row?.name ?? '').trim()
		if (!name) return null
		if (kind === 'countries') return fromWikipedia(name)
		// The article for this name near its map position (Toledo, Spain, not Toledo, Ohio),
		// else the article with its name, else the nearest article with a photo
		const lat = Number(row?.geo?.lat)
		const lng = Number(row?.geo?.log ?? row?.geo?.lng)
		const nearby = Number.isFinite(lat) && Number.isFinite(lng) ? await nearbyPhotos(lat, lng) : []
		const own = nearby.find((p) => p.title === name || p.title.startsWith(`${name},`))
		const source = own?.source ?? (await articlePhoto(name)) ?? nearby[0]?.source
		return source ? fromCommons(source) : null
	} catch {
		return null
	}
}

/** A copy kept in public/, read from the site's static files */
async function fromRepo(path: string, origin: string) {
	const assets = (globalThis as { __travsusAssets?: { fetch(request: string): Promise<Response> } }).__travsusAssets
	try {
		const res = assets ? await assets.fetch(`${origin}${path}`) : null
		if (!res?.ok) return null
		return { bytes: await res.arrayBuffer(), type: res.headers.get('content-type')?.split(';')[0] ?? '' }
	} catch {
		return null
	}
}

async function replacement(key: string, origin: string) {
	if (IN_REPO[key]) return fromRepo(IN_REPO[key], origin)
	if (ARTICLE[key]) return fromWikipedia(ARTICLE[key])
	if (UNSPLASH[key]) return get(`https://images.unsplash.com/${UNSPLASH[key]}?w=1600&q=80&fm=jpg&fit=max`)
	return fromGeo(key)
}

export async function GET(request: NextRequest, props: { params: Promise<{ key: string[] }> }) {
	const key = (await props.params).key.map((part) => decodeURIComponent(part)).join('/')
	if (!key || key.includes('..')) return new NextResponse('Not found', { status: 404 })
	const r2 = bucket()

	const stored = await r2?.get(key)
	if (stored) return new NextResponse(stored.body, { headers: { 'Content-Type': stored.httpMetadata?.contentType || typeOf(key), 'Cache-Control': LONG } })

	const found =
		(await fromCloudinaryApi(key)) ?? (await get(`https://res.cloudinary.com/${cloudinarySettings().cloud}/image/upload/${key}`)) ?? (await fromSource(key)) ?? (await replacement(key, new URL(request.url).origin))
	if (!found) return new NextResponse('Not found', { status: 404, headers: { 'Cache-Control': 'public, max-age=300' } })

	const { bytes } = found
	const contentType = found.type || typeOf(key)
	await r2?.put(key, bytes, { httpMetadata: { contentType } }).catch((error) => console.error('R2 put failed:', key, error))
	return new NextResponse(bytes, { headers: { 'Content-Type': contentType, 'Cache-Control': LONG } })
}
