// A booking's PDF voucher (owner only).
// GET: shows the PDF, to check it before sending. POST: emails it to the customer.
import { NextResponse, type NextRequest } from 'next/server'
import { isOwner } from '@/lib/admin/owner'
import { bookingEmailData, resendVoucher } from '@/lib/email/booking'

export const dynamic = 'force-dynamic'

export async function GET(_request: NextRequest, props: { params: Promise<{ id: string }> }) {
	if (!(await isOwner())) return NextResponse.json({ error: 'Not found' }, { status: 404 })
	const { id } = await props.params
	const data = await bookingEmailData(id)
	if (!data) return NextResponse.json({ error: 'Booking not found' }, { status: 404 })
	const { bookingPdf, bookingPdfName } = await import('@/lib/email/bookingPdf')
	const pdf = await bookingPdf(data)
	return new NextResponse(new Uint8Array(pdf), {
		headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${bookingPdfName(data)}"`, 'Cache-Control': 'no-store' },
	})
}

export async function POST(_request: NextRequest, props: { params: Promise<{ id: string }> }) {
	if (!(await isOwner())) return NextResponse.json({ error: 'Not found' }, { status: 404 })
	const { id } = await props.params
	const result = await resendVoucher(id)
	return NextResponse.json(result, { status: result.ok ? 200 : 500 })
}
