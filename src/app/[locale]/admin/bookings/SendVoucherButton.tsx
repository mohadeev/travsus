'use client'
// Emails a booking's PDF voucher to the customer, after a confirmation.
import { useState } from 'react'

export default function SendVoucherButton({ id, email, reference }: { id: string; email: string; reference: string }) {
	const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle')
	const [message, setMessage] = useState('')

	async function send() {
		if (!window.confirm(`Send the voucher for booking ${reference} to ${email}?`)) return
		setState('sending')
		setMessage('')
		try {
			const res = await fetch(`/api/admin/bookings/${id}/voucher`, { method: 'POST' })
			const body = await res.json().catch(() => ({}))
			if (res.ok && body.ok) {
				setState('sent')
				setMessage(`Sent to ${body.to}`)
			} else {
				setState('error')
				setMessage(body.error || `Failed (${res.status})`)
			}
		} catch (error: any) {
			setState('error')
			setMessage(error?.message || 'Network error')
		}
	}

	return (
		<div>
			<button
				type="button"
				onClick={send}
				disabled={state === 'sending'}
				className="rounded-full bg-neutral-950 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50 dark:bg-white dark:text-neutral-950"
			>
				{state === 'sending' ? 'Sending…' : state === 'sent' ? 'Send again' : 'Send voucher'}
			</button>
			{message && <p className={`mt-1 text-xs ${state === 'error' ? 'text-red-600' : 'text-emerald-700'}`}>{message}</p>}
		</div>
	)
}
