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

/** The original source saved with a tour photo, at most MAX_WIDTH wide when it is on Wikimedia */
async function fromSource(key: string) {
	const dot = key.lastIndexOf('.')
	const publicId = dot > 0 ? key.slice(0, dot) : key
	try {
		const tours = await mongoCollection('tours')
		const tour = await tours.findOne({ $or: [{ 'images.public_id': publicId }, { 'images.url': { $regex: key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$' } }] }, { projection: { images: 1 } })
		const image = (tour?.images ?? []).find((i: any) => i?.public_id === publicId || String(i?.url ?? '').endsWith(key))
		const source = String(image?.source ?? '')
		if (!/^https:\/\//.test(source)) return null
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
const ARTICLE: Record<string, string> = {
	'cd9mmcnidncyxahuwsor.jpg': 'Erg Chebbi',
	'ljj21rdgiuzarfl9sp6u.webp': 'Erg Chebbi',
	'brandmoment2_size-desktop_zcojix.jpg': 'Chefchaouen',
	'mejor-agencia-para-viajar-a-marruecos.jpg_o2n7pl.png': 'Erg Chebbi',
}

/** The main photo of a Wikipedia article, at most MAX_WIDTH wide */
async function fromWikipedia(title: string) {
	try {
		const res = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`, { headers: { 'User-Agent': UA } })
		if (!res.ok) return null
		const page: any = await res.json()
		const image = page?.originalimage
		const source = String(image?.source ?? '')
		if (!source.startsWith('https://')) return null
		const file = source.match(/\/commons\/(?:thumb\/)?[0-9a-f]\/[0-9a-f]{2}\/([^/?#]+)/)?.[1]
		return (file ? await get(`https://commons.wikimedia.org/wiki/Special:FilePath/${file}?width=1280`) : null) ?? get(source)
	} catch {
		return null
	}
}

/** City photos: the city's Wikipedia photo, found by the city's English name */
async function fromCity(key: string) {
	const id = key.match(/^cities\/city_([0-9a-f]{24})\./)?.[1]
	if (!id) return null
	try {
		const { data: city }: { data: any } = await db.from(T.cities).select(`*, ${GEO_CONTENT}`).eq('id', id).maybeSingle()
		const texts: any[] = city?.content?.translations ?? []
		const name = String((texts.find((t) => t.type === 'city' && t.language === 'en-US') ?? texts.find((t) => t.type === 'city') ?? {}).text ?? city?.name ?? '').trim()
		return name ? fromWikipedia(name) : null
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
	return fromCity(key)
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
