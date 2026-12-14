// A booking's PDF voucher (owner only).
// GET: shows the PDF, to check it before sending. POST: emails it to the customer.
// Any failure is answered with its message (and where it happened), so the
// admin page can show what went wrong.
import { NextResponse, type NextRequest } from 'next/server'
import { isOwner } from '@/lib/admin/owner'
import { bookingEmailData, resendVoucher } from '@/lib/email/booking'

export const dynamic = 'force-dynamic'

const problem = (step: string, error: any) => ({
	ok: false as const,
	error: `${step}: ${error?.message ?? String(error)}`,
	stack: String(error?.stack ?? '').split('\n').slice(0, 6).join('\n'),
})

export async function GET(_request: NextRequest, props: { params: Promise<{ id: string }> }) {
	if (!(await isOwner())) return NextResponse.json({ error: 'Not found' }, { status: 404 })
	const { id } = await props.params
	let step = 'Reading the booking'
	try {
		const data = await bookingEmailData(id)
		if (!data) return new NextResponse('Booking not found', { status: 404 })
		step = 'Loading the PDF maker'
		const { bookingPdf, bookingPdfName } = await import('@/lib/email/bookingPdf')
		step = 'Making the PDF'
		const pdf = await bookingPdf(data)
		return new NextResponse(new Uint8Array(pdf), {
			headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${bookingPdfName(data)}"`, 'Cache-Control': 'no-store' },
		})
	} catch (error: any) {
		console.error('Voucher PDF failed:', error)
		const p = problem(step, error)
		return new NextResponse(`The voucher could not be shown.\n\n${p.error}\n\n${p.stack}`, {
			status: 500,
			headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
		})
	}
}

export async function POST(_request: NextRequest, props: { params: Promise<{ id: string }> }) {
	if (!(await isOwner())) return NextResponse.json({ error: 'Not found' }, { status: 404 })
	const { id } = await props.params
	try {
		const result = await resendVoucher(id)
		return NextResponse.json(result, { status: result.ok ? 200 : 500 })
	} catch (error: any) {
		console.error('Voucher send failed:', error)
		return NextResponse.json(problem('Sending the voucher', error), { status: 500 })
	}
}
