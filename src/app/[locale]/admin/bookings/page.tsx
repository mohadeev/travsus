// The latest bookings, with each one's PDF voucher: view it, or email it to
// the customer again (e.g. when the confirmation never arrived).
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { isOwner } from '@/lib/admin/owner'
import { db, T, must } from '@/lib/db'
import { PAID_STATES } from '@/lib/dashboard'
import SendVoucherButton from './SendVoucherButton'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Bookings | TRAVSUS', robots: { index: false, follow: false } }

const day = (d: any) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '–')

export default async function AdminBookingsPage(props: { searchParams: Promise<{ q?: string }> }) {
	if (!(await isOwner())) notFound()
	const q = String((await props.searchParams).q ?? '').trim().toLowerCase()
	const rows: any[] =
		must(
			await db
				.from(T.bookings)
				.select(`id, bookingReference, orderNumber, bookingState, createdAt, selectedDate, guests, lineItems, customer:${T.users}!customerId(email, username, accountData), tour:${T.tours}(id, name)`)
				.order('createdAt', { ascending: false })
				.limit(200),
		) ?? []
	const bookings = rows
		.map((b) => {
			const name = [b.customer?.accountData?.firstname, b.customer?.accountData?.lastname].filter(Boolean).join(' ') || b.customer?.username || ''
			const total = ((b.lineItems ?? []) as any[]).filter((i) => i?.includeInTotal === true).reduce((s, i) => s + (Number(i.totalPrice) || 0), 0)
			return {
				id: String(b.id),
				reference: b.bookingReference || b.orderNumber || String(b.id).slice(-8).toUpperCase(),
				state: String(b.bookingState ?? ''),
				created: b.createdAt,
				name,
				email: b.customer?.email ?? '',
				tour: b.tour?.name?.trim() ?? '',
				guests: (b.guests?.guestAdults ?? 0) + (b.guests?.guestChildren ?? 0),
				total: Math.round(total * 100) / 100,
			}
		})
		.filter((b) => !q || [b.reference, b.name, b.email, b.tour, b.id].join(' ').toLowerCase().includes(q))

	return (
		<main className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
			<h1 className="text-2xl font-bold">Bookings</h1>
			<p className="mt-1 text-sm text-neutral-500">
				The latest 200 bookings. “View PDF” opens the voucher without sending anything; “Send voucher” emails it to the customer.
			</p>
			<form className="mt-5 flex gap-2">
				<input
					name="q"
					defaultValue={q}
					placeholder="Search by reference, name, email or tour"
					className="w-full max-w-md rounded-full border border-neutral-300 px-4 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-900"
				/>
				<button className="rounded-full bg-neutral-950 px-4 py-2 text-sm font-semibold text-white dark:bg-white dark:text-neutral-950">Search</button>
			</form>
			<div className="mt-6 overflow-x-auto rounded-2xl border border-neutral-200 dark:border-neutral-800">
				<table className="w-full text-left text-sm">
					<thead className="bg-neutral-50 text-xs uppercase tracking-wide text-neutral-500 dark:bg-neutral-900">
						<tr>
							<th className="px-4 py-3">Reference</th>
							<th className="px-4 py-3">Booked</th>
							<th className="px-4 py-3">Customer</th>
							<th className="px-4 py-3">Tour</th>
							<th className="px-4 py-3">Guests</th>
							<th className="px-4 py-3">Total</th>
							<th className="px-4 py-3">State</th>
							<th className="px-4 py-3">Voucher</th>
						</tr>
					</thead>
					<tbody>
						{bookings.map((b) => (
							<tr key={b.id} className="border-t border-neutral-200 align-top dark:border-neutral-800">
								<td className="px-4 py-3 font-mono text-xs">{b.reference}</td>
								<td className="whitespace-nowrap px-4 py-3">{day(b.created)}</td>
								<td className="px-4 py-3">
									<div className="font-medium">{b.name || '–'}</div>
									<div className="text-xs text-neutral-500">{b.email || 'no email'}</div>
								</td>
								<td className="max-w-xs px-4 py-3">{b.tour || '–'}</td>
								<td className="px-4 py-3">{b.guests}</td>
								<td className="whitespace-nowrap px-4 py-3">€{b.total.toFixed(2)}</td>
								<td className="px-4 py-3">
									<span
										className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
											PAID_STATES.includes(b.state) ? 'bg-emerald-100 text-emerald-800' : 'bg-neutral-100 text-neutral-600'
										}`}
									>
										{b.state || '–'}
									</span>
								</td>
								<td className="px-4 py-3">
									<div className="flex flex-col items-start gap-1.5">
										<a href={`/api/admin/bookings/${b.id}/voucher`} target="_blank" rel="noreferrer" className="text-xs font-semibold text-blue-600 hover:underline">
											View PDF
										</a>
										{b.email && <SendVoucherButton id={b.id} email={b.email} reference={b.reference} />}
									</div>
								</td>
							</tr>
						))}
						{!bookings.length && (
							<tr>
								<td colSpan={8} className="px-4 py-10 text-center text-neutral-500">
									No bookings found.
								</td>
							</tr>
						)}
					</tbody>
				</table>
			</div>
		</main>
	)
}
