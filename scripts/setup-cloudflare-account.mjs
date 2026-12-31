// Sets up travsus.com in the Cloudflare account of CLOUDFLARE_API_TOKEN, the same
// as in the old account: the zone (DNS) and its email records. Safe to run again:
// existing records are left as they are. The site's own addresses (travsus.com,
// www) are created by the worker's custom domains on deploy, not here.
// Used by .github/workflows/deploy-live.yml when it is run with a token input.
const API = 'https://api.cloudflare.com/client/v4'
const token = process.env.CLOUDFLARE_API_TOKEN
const call = async (path, init = {}) => {
	const res = await fetch(API + path, { ...init, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } })
	const body = await res.json()
	if (!body.success) throw new Error(`${init.method ?? 'GET'} ${path}: ${JSON.stringify(body.errors)}`)
	return body.result
}

const RECORDS = [
	{ type: 'MX', name: 'travsus.com', content: 'mx.zoho.eu', priority: 10 },
	{ type: 'MX', name: 'travsus.com', content: 'mx2.zoho.eu', priority: 20 },
	{ type: 'MX', name: 'travsus.com', content: 'mx3.zoho.eu', priority: 50 },
	{ type: 'TXT', name: 'travsus.com', content: '"v=spf1 include:spf.ipzmarketing.com include:zohomail.eu ~all"' },
	{ type: 'TXT', name: 'travsus.com', content: '"brevo-code:0ba2fdbb66aac9dd072b966638c388f1"' },
	{ type: 'TXT', name: '_dmarc.travsus.com', content: '"v=DMARC1; p=none; rua=mailto:rua@dmarc.brevo.com"' },
	{ type: 'CNAME', name: 'brevo1._domainkey.travsus.com', content: 'b1.travsus-com.dkim.brevo.com', proxied: false },
	{ type: 'CNAME', name: 'brevo2._domainkey.travsus.com', content: 'b2.travsus-com.dkim.brevo.com', proxied: false },
	{ type: 'TXT', name: 'zmail._domainkey.travsus.com', content: '"v=DKIM1; k=rsa; p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCkywa9xbQGLG8mZ/WS1k+lbMZ2ltjaF8KRIBLPXXuNv9nxkyUSCpIc575iO8SM3VKwyibBdWeFkccJpxPPugXpH/Y6E6lmUUbfY1yjSJPAZExH82z/I9+Ka9vFZOnlrG11ykEkhWymNFWqfz+lJrMoeVFx2yh4IDx+2lOY3viyxQIDAQAB"' },
]

const [account] = await call('/accounts')
console.log(`Account: ${account.name}`)
let [zone] = await call('/zones?name=travsus.com')
if (!zone) {
	zone = await call('/zones', { method: 'POST', body: JSON.stringify({ name: 'travsus.com', account: { id: account.id }, type: 'full' }) })
	console.log('Added travsus.com to this account')
}
console.log(`Zone status: ${zone.status}`)
const existing = await call(`/zones/${zone.id}/dns_records?per_page=500`)
for (const record of RECORDS) {
	const same = existing.find((r) => r.type === record.type && r.name === record.name && r.content.replace(/"/g, '') === record.content.replace(/"/g, ''))
	if (same) continue
	await call(`/zones/${zone.id}/dns_records`, { method: 'POST', body: JSON.stringify({ ttl: 1, ...record }) })
	console.log(`Added ${record.type} ${record.name}`)
}
// The account's workers.dev address, where the site runs until the domain is active here
try {
	const sub = await call(`/accounts/${account.id}/workers/subdomain`)
	console.log(`workers.dev address: ${sub.subdomain}.workers.dev`)
} catch {
	for (const name of ['travsus', 'travsus-site', `travsus-${account.id.slice(0, 6)}`]) {
		try {
			await call(`/accounts/${account.id}/workers/subdomain`, { method: 'PUT', body: JSON.stringify({ subdomain: name }) })
			console.log(`workers.dev address created: ${name}.workers.dev`)
			break
		} catch (error) {
			console.log(`workers.dev name ${name} not available: ${error.message}`)
		}
	}
}
if (zone.status !== 'active') {
	console.log(`::notice title=Change the nameservers at Namecheap::travsus.com > Nameservers > Custom DNS: ${zone.name_servers.join(' and ')}`)
}
