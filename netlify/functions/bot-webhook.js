const https = require('https');
const { URL } = require('url');

const CONFIG = {
    // The bot reads the same data the dashboard does. Since v3.7.0 that is the RAPT Brew Data
    // Stream, served by hydrometers.js; the legacy api.rapt.io went stale on 25 Nov 2026.
    hydrometersUrl: `${process.env.URL || 'https://rapt.rockyroo.fish'}/.netlify/functions/hydrometers`,
    telegramToken: process.env.TELEGRAM_BOT_TOKEN,
    telegramChatId: process.env.TELEGRAM_CHAT_ID,
    tempDangerMin: process.env.TEMP_DANGER_MIN ? parseFloat(process.env.TEMP_DANGER_MIN) : 18,
    tempWarningMin: process.env.TEMP_WARNING_MIN ? parseFloat(process.env.TEMP_WARNING_MIN) : 20,
    tempWarningMax: process.env.TEMP_WARNING_MAX ? parseFloat(process.env.TEMP_WARNING_MAX) : 26,
    tempDangerMax: process.env.TEMP_DANGER_MAX ? parseFloat(process.env.TEMP_DANGER_MAX) : 28,
};

function makeRequest(url, options = {}) {
    return new Promise((resolve, reject) => {
        const parsedUrl = new URL(url);
        const req = https.request({
            hostname: parsedUrl.hostname,
            path: parsedUrl.pathname + parsedUrl.search,
            method: options.method || 'GET',
            headers: options.headers || {}
        }, (res) => {
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => {
                if (res.statusCode >= 200 && res.statusCode < 300) {
                    try { resolve(JSON.parse(data)); } catch (e) { resolve(data); }
                } else {
                    reject(new Error(`HTTP ${res.statusCode}: ${data}`));
                }
            });
        });
        req.on('error', reject);
        if (options.body) req.write(options.body);
        req.end();
    });
}

async function sendTelegram(chatId, message) {
    const url = `https://api.telegram.org/bot${CONFIG.telegramToken}/sendMessage`;
    const body = JSON.stringify({ chat_id: chatId, text: message, parse_mode: 'HTML' });
    await makeRequest(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
        body
    });
}

// OG and the session come from hydrometers.js too, so the bot and the dashboard always agree
async function getDeviceData() {
    const { devices } = await makeRequest(CONFIG.hydrometersUrl, {
        method: 'GET',
        headers: { 'Accept': 'application/json' }
    });

    return (devices || []).map(device => {
        const telemetry = device.telemetry || [];
        const latest = telemetry.length > 0
            ? [...telemetry].sort((a, b) => new Date(b.createdOn) - new Date(a.createdOn))[0]
            : null;
        return { device, latest, og: device.og || null, profileName: device.profileName || null, targetFG: device.targetFG || null };
    });
}

function tempStatus(temp) {
    if (temp == null) return 'No reading';
    if (temp > CONFIG.tempDangerMax) return `Too high (above ${CONFIG.tempDangerMax}C)`;
    if (temp > CONFIG.tempWarningMax) return `Running high (above ${CONFIG.tempWarningMax}C)`;
    if (temp < CONFIG.tempDangerMin) return `Too low (below ${CONFIG.tempDangerMin}C)`;
    if (temp < CONFIG.tempWarningMin) return `Running low (below ${CONFIG.tempWarningMin}C)`;
    return 'Good';
}

function greeting() {
    const hour = parseInt(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hour12: false, timeZone: 'Europe/London' }).format(new Date()));
    if (hour >= 5 && hour < 12) return 'Good morning, Javier';
    if (hour >= 12 && hour < 18) return 'Good afternoon, Javier';
    return 'Good evening, Javier';
}

function buildResponse(command, readings) {
    if (readings.length === 0) return `${greeting()} — no devices found.`;

    const lines = [`${greeting()} — here's your brew update:\n`];

    for (const { device, latest, og, profileName, targetFG } of readings) {
        const name = profileName || device.name || device.id;
        const temp = latest ? latest.temperature : null;
        const gravity = latest ? latest.gravity : null;
        const gravSG = gravity != null ? (gravity / 1000).toFixed(3) : null;
        const ogSG = og ? og / 1000 : null;
        const abv = ogSG && gravSG ? Math.max(0, (ogSG - parseFloat(gravSG)) * 131.25) : null;
        const attenuation = ogSG && gravSG
            ? Math.max(0, Math.min(100, ((ogSG - parseFloat(gravSG)) / (ogSG - 1.0)) * 100))
            : null;

        if (command === '/temp') {
            lines.push(`<b>${name}</b>`);
            lines.push(temp != null ? `  ${temp.toFixed(1)}C — ${tempStatus(temp)}` : '  No temperature data');

        } else if (command === '/gravity') {
            lines.push(`<b>${name}</b>`);
            lines.push(gravSG ? `  ${gravSG} SG` : '  No gravity data');
            if (ogSG) lines.push(`  OG: ${ogSG.toFixed(3)}`);
            if (targetFG) lines.push(`  Target FG: ${(targetFG / 1000).toFixed(3)}`);

        } else if (command === '/abv') {
            lines.push(`<b>${name}</b>`);
            lines.push(abv != null ? `  ABV: ${abv.toFixed(2)}%` : '  Not enough data to calculate ABV');
            if (attenuation != null) lines.push(`  Attenuation: ${attenuation.toFixed(1)}%`);

        } else if (command === '/battery') {
            lines.push(`<b>${name}</b>`);
            lines.push(latest && latest.battery != null ? `  Battery: ${latest.battery.toFixed(0)}%` : '  No battery data');

        } else if (command === '/status') {
            lines.push(`<b>${name}</b>`);
            if (temp != null) lines.push(`  Temp: ${temp.toFixed(1)}C (${tempStatus(temp)})`);
            if (gravSG) lines.push(`  Gravity: ${gravSG} SG`);
            if (abv != null) lines.push(`  ABV: ${abv.toFixed(2)}%`);
            if (attenuation != null) lines.push(`  Attenuation: ${attenuation.toFixed(1)}%`);
            if (latest && latest.battery != null) lines.push(`  Battery: ${latest.battery.toFixed(0)}%`);
        }

        lines.push('');
    }

    return lines.join('\n').trim();
}

const HELP_TEXT = `Raptzilla Bot — available commands:

/temp — current temperature
/gravity — current gravity (SG)
/abv — current ABV and attenuation
/battery — battery level
/status — everything at once
/pause — silence all alerts
/resume — re-enable alerts
/help — this message`;

async function setAlertsPaused(paused) {
    const body = JSON.stringify({ alertsPaused: paused });
    await makeRequest('https://rapt.rockyroo.fish/.netlify/functions/cold-crash', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
        body,
    });
}

exports.handler = async (event) => {
    if (event.httpMethod !== 'POST') {
        return { statusCode: 200, body: 'ok' };
    }

    let update;
    try {
        update = JSON.parse(event.body);
    } catch {
        return { statusCode: 200, body: 'ok' };
    }

    const message = update.message || update.edited_message;
    if (!message || !message.text) return { statusCode: 200, body: 'ok' };

    const chatId = message.chat.id;
    const text = message.text.trim().toLowerCase().split('@')[0];

    // Only respond to the configured chat (security — ignore messages from other chats)
    if (CONFIG.telegramChatId && String(chatId) !== String(CONFIG.telegramChatId)) {
        console.log(`Ignored message from unauthorized chat ${chatId}`);
        return { statusCode: 200, body: 'ok' };
    }

    const commands = ['/temp', '/gravity', '/abv', '/battery', '/status'];

    if (text === '/help' || text === '/start') {
        await sendTelegram(chatId, HELP_TEXT);
        return { statusCode: 200, body: 'ok' };
    }

    if (text === '/pause') {
        try { await setAlertsPaused(true); } catch (e) { console.error('setAlertsPaused error:', e.message); }
        await sendTelegram(chatId, `${greeting()} — alerts paused. Send /resume whenever you want them back.`);
        return { statusCode: 200, body: 'ok' };
    }

    if (text === '/resume') {
        try { await setAlertsPaused(false); } catch (e) { console.error('setAlertsPaused error:', e.message); }
        await sendTelegram(chatId, `${greeting()} — alerts are back on. I'll let you know if anything looks off.`);
        return { statusCode: 200, body: 'ok' };
    }

    if (!commands.includes(text)) {
        return { statusCode: 200, body: 'ok' };
    }

    try {
        const readings = await getDeviceData();
        const reply = buildResponse(text, readings);
        await sendTelegram(chatId, reply);
    } catch (err) {
        console.error('bot-webhook error:', err.message);
        await sendTelegram(chatId, `Error fetching data: ${err.message}`);
    }

    return { statusCode: 200, body: 'ok' };
};
