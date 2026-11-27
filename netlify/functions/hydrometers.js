// hydrometers.js — the data endpoint the dashboard and the desk display call.
//
// Since v3.7.0 the data comes from the RAPT Brew Data Stream, not api.rapt.io. The legacy
// API stopped receiving the Pill's readings on 25 Nov 2026 and is deprecated on 31/12/26.
// RAPT Brew POSTs each reading to rapt-stream.mjs, which stores it raw in Blobs store
// 'rapt-stream', one array per UTC day under deliveries/YYYY-MM-DD. This reads those back
// and builds the same response shape the old API produced, so neither client had to change.
//
// A delivery body looks like:
//   { event: 'telemetry', deviceId, deviceType: 'PillHydrometer', name, timestamp,
//     data: { temperature, gravity, battery, rssi } }
// Gravity arrives as SG (1.042); everything below works in RAPT units (1042), as before.

// Get configuration from environment variables
const CONFIG = {
    manualOriginalGravity: process.env.RAPT_MANUAL_OG ? parseFloat(process.env.RAPT_MANUAL_OG) : null,
    // Temperature limits (defaults: danger < 18 or > 28, warning 18-20 or 26-28, good 20-26)
    tempDangerMin: process.env.TEMP_DANGER_MIN ? parseFloat(process.env.TEMP_DANGER_MIN) : 18,
    tempWarningMin: process.env.TEMP_WARNING_MIN ? parseFloat(process.env.TEMP_WARNING_MIN) : 20,
    tempWarningMax: process.env.TEMP_WARNING_MAX ? parseFloat(process.env.TEMP_WARNING_MAX) : 26,
    tempDangerMax: process.env.TEMP_DANGER_MAX ? parseFloat(process.env.TEMP_DANGER_MAX) : 28,
    // Debug mode - enables verbose logging (not recommended for production)
    debug: process.env.DEBUG === 'true'
};

const STREAM_STORE = 'rapt-stream';
const STREAM_KEY_PREFIX = 'deliveries/';

// A short in-memory cache spares Blobs the dashboard's and the desk display's polling, and
// the last good response is served stale if a read fails.
const CACHE_FRESH_MS = 60 * 1000;
const CACHE_STALE_MAX_MS = 30 * 60 * 1000;

// Readings are searched over a wide window so the gravity jump that marks pitching stays
// visible for a whole ferment. Only the last week goes to the client, and the stream sends
// every 15 minutes where the old API was hourly, so anything older than FULL_RES_HOURS is
// thinned to one reading an hour. That keeps the payload the size the desk display was
// built for (about 200 readings at most, against 168 before).
const SESSION_SEARCH_DAYS = 30;
const TELEMETRY_RETURN_DAYS = 7;
const FULL_RES_HOURS = 12;

// A Pill out of the liquid (being cleaned, on the charger, dropped in) reads nonsense,
// 1.147 to 1.615 seen in 2026. Such readings must never start a session or become the OG:
// before v3.7.0 they did, and the dashboard showed 23% and 72% ABV.
const PLAUSIBLE_MIN = 980;
const PLAUSIBLE_MAX = 1150;
const GRAVITY_JUMP_THRESHOLD = 8;   // points, e.g. 1.010 -> 1.060 is a 50 point jump
const OG_SETTLE_POINTS = 2;         // OG is taken once two readings agree this closely

const DAY_MS = 24 * 60 * 60 * 1000;

let cache = null; // { at, devices }

const isPlausible = g => g >= PLAUSIBLE_MIN && g <= PLAUSIBLE_MAX;
const toPoints = sg => (sg < 2 ? sg * 1000 : sg);

async function loadDeliveries(event) {
    // exports.handler is Netlify's Lambda compatibility mode, where Blobs is not wired up
    // automatically: connectLambda(event) has to run before getStore().
    const { connectLambda, getStore } = require('@netlify/blobs');
    connectLambda(event);
    const store = getStore(STREAM_STORE);

    const keys = [];
    for (let i = SESSION_SEARCH_DAYS; i >= 0; i--) {
        keys.push(`${STREAM_KEY_PREFIX}${new Date(Date.now() - i * DAY_MS).toISOString().slice(0, 10)}`);
    }
    const days = await Promise.all(keys.map(k => store.get(k, { type: 'json' })));
    return days.filter(Array.isArray).flat();
}

// Turn raw deliveries into readings grouped by device, oldest first. Test sends from the
// RAPT Brew page repeat the latest real reading, so readings are de-duplicated by timestamp.
function groupReadings(deliveries) {
    const devices = new Map();
    const seen = new Set();

    for (const { body } of deliveries) {
        if (!body || body.event !== 'telemetry' || !body.data || !body.timestamp || !body.deviceId) continue;
        const dedupeKey = `${body.deviceId}|${body.timestamp}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);

        if (!devices.has(body.deviceId)) {
            devices.set(body.deviceId, { id: body.deviceId, name: body.name, deviceType: body.deviceType, readings: [] });
        }
        const device = devices.get(body.deviceId);
        if (body.name) device.name = body.name;

        const { temperature, gravity, battery, rssi } = body.data;
        device.readings.push({
            createdOn: body.timestamp,
            temperature: temperature ?? null,
            gravity: gravity != null ? toPoints(gravity) : null,
            battery: battery ?? null,
            rssi: rssi ?? null
        });
    }

    for (const device of devices.values()) {
        device.readings.sort((a, b) => new Date(a.createdOn) - new Date(b.createdOn));
    }
    return [...devices.values()];
}

// The stream carries no gravity velocity, which the old API supplied. Compute it as points
// per day against the reading nearest to 24 hours earlier, needing at least 6 hours of gap.
// Negative means dropping, matching what the dashboard and its ETA maths expect.
function addVelocity(readings) {
    const times = readings.map(r => new Date(r.createdOn).getTime());
    for (let i = 0; i < readings.length; i++) {
        const r = readings[i];
        r.gravityVelocity = null;
        if (!isPlausible(r.gravity)) continue;

        const target = times[i] - DAY_MS;
        let lo = 0, hi = i - 1, k = -1;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (times[mid] <= target) { k = mid; lo = mid + 1; } else { hi = mid - 1; }
        }
        if (k < 0) k = 0;
        const dt = (times[i] - times[k]) / DAY_MS;
        if (k < i && dt >= 0.25 && isPlausible(readings[k].gravity)) {
            r.gravityVelocity = parseFloat(((r.gravity - readings[k].gravity) / dt).toFixed(3));
        }
    }
}

// The brew starts at the last jump of GRAVITY_JUMP_THRESHOLD or more between consecutive
// plausible readings. Returns its index in readings, or -1 if there is none in the window.
function findSessionStart(readings) {
    let start = -1;
    let prev = null;
    readings.forEach((r, i) => {
        if (!isPlausible(r.gravity)) return;
        if (prev !== null && r.gravity - prev >= GRAVITY_JUMP_THRESHOLD) start = i;
        prev = r.gravity;
    });
    return start;
}

// OG is the first plausible reading from `from` onwards that the next plausible reading
// agrees with, so a reading taken while the Pill is still settling is skipped.
function findOG(readings, from) {
    const plausible = readings.slice(from).filter(r => isPlausible(r.gravity));
    if (plausible.length === 0) return null;
    for (let i = 0; i < plausible.length - 1; i++) {
        if (Math.abs(plausible[i + 1].gravity - plausible[i].gravity) <= OG_SETTLE_POINTS) return plausible[i].gravity;
    }
    return plausible[0].gravity;
}

function buildDevice({ id, name, deviceType, readings }) {
    addVelocity(readings);
    const latest = readings[readings.length - 1];

    const device = {
        id,
        name: name || 'Pill',
        deviceType,
        firmwareVersion: null,             // not in the stream
        active: true,
        lastActivityTime: latest.createdOn,
        temperature: latest.temperature,
        gravity: latest.gravity,
        gravityVelocity: latest.gravityVelocity,
        battery: latest.battery,
        rssi: latest.rssi,
        og: null
    };

    const startIdx = findSessionStart(readings);
    let session = readings;
    if (startIdx >= 0) {
        session = readings.slice(startIdx);
        device.sessionStartDate = readings[startIdx].createdOn;
        console.log(`   ${device.name}: session start ${device.sessionStartDate}`);
    }

    const og = CONFIG.manualOriginalGravity || findOG(readings, Math.max(0, startIdx));
    device.og = og;
    if (og) console.log(`   ${device.name}: OG ${og} (${(og / 1000).toFixed(3)})`);

    // OG is settled, so the client only needs the last week of the session, thinned to one
    // reading an hour beyond the most recent FULL_RES_HOURS
    const returnFrom = Date.now() - TELEMETRY_RETURN_DAYS * DAY_MS;
    const fullResFrom = Date.now() - FULL_RES_HOURS * 60 * 60 * 1000;
    const hoursSeen = new Set();
    device.telemetry = session
        .filter(t => {
            const ms = new Date(t.createdOn).getTime();
            if (ms < returnFrom) return false;
            if (ms >= fullResFrom) return true;
            const hour = Math.floor(ms / 3600000);
            if (hoursSeen.has(hour)) return false;
            hoursSeen.add(hour);
            return true;
        })
        .map(t => {
            if (!og || t.gravity == null) return { ...t, abv: null, attenuation: null };
            const ogSG = og / 1000;
            const fgSG = t.gravity / 1000;
            // ABV by the standard formula; attenuation is how much of the sugar is gone
            const abv = (ogSG - fgSG) * 131.25;
            const attenuation = ((ogSG - fgSG) / (ogSG - 1.0)) * 100;
            return {
                ...t,
                abv: parseFloat(Math.max(0, abv).toFixed(2)),
                attenuation: parseFloat(Math.max(0, Math.min(100, attenuation)).toFixed(1))
            };
        });

    return device;
}

async function fetchHydrometers(event) {
    const deliveries = await loadDeliveries(event);
    const devices = groupReadings(deliveries).filter(d => d.readings.length > 0).map(buildDevice);
    console.log(`📊 ${deliveries.length} deliveries, ${devices.length} device(s)`);
    if (CONFIG.debug && devices[0]) console.log(JSON.stringify({ ...devices[0], telemetry: devices[0].telemetry.slice(-2) }, null, 2));
    return devices;
}

// Netlify Function handler
exports.handler = async (event, context) => {
    // Determine allowed origin based on request
    const origin = event.headers.origin || event.headers.Origin || '';
    const allowedOrigins = [
        'http://localhost:5173',  // Vite dev server
        'http://localhost:8888',  // Netlify dev
        'https://rapt-dashboard.netlify.app',  // Netlify deploy URL
        'https://rapt.rockyroo.fish',  // Production custom domain
    ];

    const isAllowedOrigin = allowedOrigins.some(allowed => origin.startsWith(allowed));
    const corsOrigin = isAllowedOrigin ? origin : allowedOrigins[allowedOrigins.length - 1];

    // Set CORS headers
    const headers = {
        'Access-Control-Allow-Origin': corsOrigin,
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Content-Type': 'application/json'
    };

    // Handle preflight
    if (event.httpMethod === 'OPTIONS') {
        return { statusCode: 200, headers, body: '' };
    }

    // Only allow GET requests
    if (event.httpMethod !== 'GET') {
        return { statusCode: 405, headers, body: JSON.stringify({ error: 'Method not allowed' }) };
    }

    const respond = (devices, fetchedAt, stale) => ({
        statusCode: 200,
        headers,
        body: JSON.stringify({
            devices,
            config: {
                tempDangerMin: CONFIG.tempDangerMin,
                tempWarningMin: CONFIG.tempWarningMin,
                tempWarningMax: CONFIG.tempWarningMax,
                tempDangerMax: CONFIG.tempDangerMax
            },
            source: 'rapt-brew-stream',
            fetchedAt: new Date(fetchedAt).toISOString(),
            stale
        })
    });

    if (cache && Date.now() - cache.at < CACHE_FRESH_MS) {
        console.log('📦 Serving cached response');
        return respond(cache.devices, cache.at, false);
    }

    try {
        const data = await fetchHydrometers(event);
        cache = { at: Date.now(), devices: data };
        return respond(data, cache.at, false);
    } catch (error) {
        console.error('❌ Failed to read the stream:', error.message);
        if (cache && Date.now() - cache.at < CACHE_STALE_MAX_MS) {
            console.warn('⚠️  Serving stale data');
            return respond(cache.devices, cache.at, true);
        }
        return { statusCode: 500, headers, body: JSON.stringify({ error: error.message }) };
    }
};
