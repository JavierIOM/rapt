// rapt-stream.mjs — receives the RAPT Brew "Data Stream" (formerly webhooks) for the Pill.
//
// RAPT Brew replaced the legacy api.rapt.io (deprecated 31/12/26) and has no public API yet,
// but it will POST each reading to a Custom webhook URL, at most every 15 minutes on the free
// plan. This is that URL. RAPT owns the payload format and does not document it, so every
// delivery is stored raw, one Blobs key per day, and kept for KEEP_DAYS.
//
// POST  stores a delivery. GET returns recent deliveries (?days=N, default 1).
// Both need the header  X-Raptzilla-Token: <RAPT_STREAM_SECRET>  and fail closed without it.
//
// This is a Functions v2 handler on purpose. Each POST is a read-then-append, which needs
// strong consistency, and the Lambda compatibility mode (exports.handler) does not provide the
// uncached edge URL that strong reads require.

import { timingSafeEqual } from 'node:crypto';
import { getStore } from '@netlify/blobs';

const STORE_NAME = 'rapt-stream';
const KEY_PREFIX = 'deliveries/';
const KEEP_DAYS = 45;
const MAX_BODY_BYTES = 64 * 1024;

const json = (status, body) => new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
});

function tokenMatches(provided, expected) {
    const a = Buffer.from(String(provided || ''));
    const b = Buffer.from(String(expected));
    return a.length === b.length && timingSafeEqual(a, b);
}

const dayKey = date => `${KEY_PREFIX}${date.toISOString().slice(0, 10)}`;

export default async (req) => {
    const secret = process.env.RAPT_STREAM_SECRET;
    if (!secret) return json(503, { error: 'Stream receiver not configured' });

    if (!tokenMatches(req.headers.get('x-raptzilla-token'), secret)) {
        return json(401, { error: 'Unauthorized' });
    }

    let store;
    try {
        store = getStore({ name: STORE_NAME, consistency: 'strong' });
    } catch (e) {
        return json(500, { error: 'Blobs unavailable' });
    }

    if (req.method === 'GET') {
        const url = new URL(req.url);
        const days = Math.min(KEEP_DAYS, Math.max(1, parseInt(url.searchParams.get('days'), 10) || 1));
        const deliveries = [];
        try {
            for (let i = days - 1; i >= 0; i--) {
                const day = await store.get(dayKey(new Date(Date.now() - i * 864e5)), { type: 'json' });
                if (Array.isArray(day)) deliveries.push(...day);
            }
        } catch (e) {
            console.error('rapt-stream: read failed:', e.message);
            return json(500, { error: 'Could not read deliveries' });
        }
        return json(200, { count: deliveries.length, deliveries });
    }

    if (req.method !== 'POST') return json(405, { error: 'Method not allowed' });

    const raw = await req.text();
    if (Buffer.byteLength(raw) > MAX_BODY_BYTES) return json(413, { error: 'Payload too large' });

    let body;
    try { body = JSON.parse(raw); } catch { body = raw; }

    // RAPT signs each delivery with a secret it shows once when the stream is saved. The
    // scheme is undocumented, so keep the request headers (minus our own token and Netlify's
    // edge noise) until it is known.
    const keptHeaders = Object.fromEntries([...req.headers].filter(([k]) =>
        k !== 'x-raptzilla-token' && !/^(x-nf-|x-forwarded-|x-country|x-language|client-ip|via|connection)/.test(k)
    ));

    const now = new Date();
    const delivery = { receivedAt: now.toISOString(), headers: keptHeaders, body };

    try {
        const key = dayKey(now);
        const day = (await store.get(key, { type: 'json' })) || [];
        day.push(delivery);
        await store.setJSON(key, day);

        // Prune the day that just fell out of the window. Readings arrive every 15 minutes,
        // so checking one key per delivery keeps the store bounded without a scheduled job.
        await store.delete(dayKey(new Date(now.getTime() - KEEP_DAYS * 864e5)));
    } catch (e) {
        console.error('rapt-stream: store failed:', e.message);
        return json(500, { error: 'Could not store delivery' });
    }

    console.log(`rapt-stream: stored delivery (${Buffer.byteLength(raw)} bytes)`);
    return json(200, { ok: true });
};
