// Our photos used to be served by Cloudinary (res.cloudinary.com/travsus).
// They are now kept in Cloudflare R2 and served from our own domain at
// /api/img/<path> (src/app/api/img/[...key]/route.ts), which copies each photo
// from Cloudinary or its original source the first time it is asked for.
// Every Cloudinary address the site reads or writes is turned into that one.

const SITE = (process.env.NEXT_PUBLIC_SITE_URL || 'https://www.travsus.com').replace(/\/$/, '')

/** A Cloudinary photo address: transformations and version are dropped, the rest is the photo's path */
const CLOUDINARY_URL = /https?:\/\/res\.cloudinary\.com\/travsus\/image\/upload\/((?:[a-z]{1,3}_[^/\s"'(),]*(?:,[a-z]{1,3}_[^/\s"'(),]*)*\/)*)(?:v\d+\/)?([^\s"'?#()]+)/g

/** The R2 key ("tours/abc/xyz.jpg") of a Cloudinary or /api/img address, or null */
export function imageKey(url: string): string | null {
	if (typeof url !== 'string') return null
	const ours = url.match(/\/api\/img\/([^?#]+)/)
	if (ours) return decodeURIComponent(ours[1])
	const m = new RegExp(CLOUDINARY_URL.source).exec(url)
	return m ? decodeURIComponent(m[2]) : null
}

/** Same photo, served from our domain (other addresses are returned unchanged) */
export function siteImageUrl(url: string): string {
	if (typeof url !== 'string' || !url.includes('res.cloudinary.com/travsus/')) return url
	return url.replace(CLOUDINARY_URL, (_m, _t, path: string) => `${SITE}/api/img/${path}`)
}

/** Replaces Cloudinary addresses in every string of a value read from the database */
export function rewriteImages<T>(value: T): T {
	if (typeof value === 'string') return (value.includes('res.cloudinary.com/travsus/') ? siteImageUrl(value) : value) as T
	if (Array.isArray(value)) {
		for (let i = 0; i < value.length; i++) value[i] = rewriteImages(value[i])
		return value
	}
	if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
		for (const key of Object.keys(value)) (value as any)[key] = rewriteImages((value as any)[key])
	}
	return value
}

export const isSiteImage = (src: unknown): src is string => typeof src === 'string' && src.includes('/api/img/')
