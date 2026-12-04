const express = require('express');
const cors = require('cors');
const axios = require('axios');
const https = require('https');
const http = require('http');

const app = express();
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS ||
    'https://a2zdwnlodr.web.app,https://a2zdwnlodr.firebaseapp.com,https://my-fast-downloader-7z8r.onrender.com,http://localhost:3000')
    .split(',').map(x => x.trim());
app.use(cors({
    origin: (origin, cb) => cb(null, !origin || ALLOWED_ORIGINS.includes(origin)),
    exposedHeaders: ['Content-Length']
}));
app.use(express.json());
// ==========================================
// ADMIN CONFIG + STATS + LOGIN
// ==========================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
app.set('trust proxy', 1);

// Render free me disk reset hoti hai; persistent disk ho to DATA_DIR uski taraf point karo
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const CFG_FILE = path.join(DATA_DIR, 'config.json');
const STATS_FILE = path.join(DATA_DIR, 'stats.json');
const envKeys = (process.env.RAPIDAPI_KEYS || '').split(',').map(s => s.trim()).filter(Boolean);
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';

const DEFAULT_CFG = {
    downloadsEnabled: true, notice: '',
    adsEnabled: true, adLink: 'https://omg10.com/4/11726573', adCooldownMin: 5, showBanners: true,
    telegramLink: 'https://t.me/YOUR_CHANNEL', telegramPopup: true, telegramDelayMin: 6, telegramRepeatMin: 0,
    retentionDays: 7, adTagHtml: '', adCloseDelaySec: 5
};
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };
const writeJson = (f, v) => {
    try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2)); }
    catch (e) { console.warn('Save failed:', e.message); }
};
let cfg = { ...DEFAULT_CFG, ...readJson(CFG_FILE, {}) };
let stats = readJson(STATS_FILE, { total: 0, failed: 0, days: {} });

let statsTimer;
function bump(kind) {
    const day = new Date().toISOString().slice(0, 10);
    const d = stats.days[day] || (stats.days[day] = { ok: 0, fail: 0 });
    d[kind]++;
    if (kind === 'ok') stats.total++; else stats.failed++;
    const keys = Object.keys(stats.days).sort();
    while (keys.length > 30) delete stats.days[keys.shift()];
    clearTimeout(statsTimer);
    statsTimer = setTimeout(() => writeJson(STATS_FILE, stats), 5000);
}

function cleanCfg(b) {
    const bool = (v, d) => typeof v === 'boolean' ? v : d;
    const num = (v, d, lo, hi) => { v = Number(v); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
    const url = (v, d) => /^https?:\/\//i.test(String(v || '').trim()) ? String(v).trim().slice(0, 500) : d;
    return {
        downloadsEnabled: bool(b.downloadsEnabled, cfg.downloadsEnabled),
        notice: String(b.notice == null ? cfg.notice : b.notice).slice(0, 300),
        adsEnabled: bool(b.adsEnabled, cfg.adsEnabled),
        adLink: url(b.adLink, cfg.adLink),
        adCooldownMin: num(b.adCooldownMin, cfg.adCooldownMin, 0, 1440),
        showBanners: bool(b.showBanners, cfg.showBanners),
        telegramLink: url(b.telegramLink, cfg.telegramLink),
        telegramPopup: bool(b.telegramPopup, cfg.telegramPopup),
        telegramDelayMin: num(b.telegramDelayMin, cfg.telegramDelayMin, 0, 1440),
        telegramRepeatMin: num(b.telegramRepeatMin, cfg.telegramRepeatMin, 0, 1440),
        retentionDays: Math.round(num(b.retentionDays, cfg.retentionDays, 1, 365)),
        adTagHtml: String(b.adTagHtml == null ? cfg.adTagHtml : b.adTagHtml).slice(0, 5000),
        adCloseDelaySec: Math.round(num(b.adCloseDelaySec, cfg.adCloseDelaySec, 0, 30))
    };
}

// Stateless signed token (12 ghante)
const SECRET = crypto.createHash('sha256').update('fd-admin:' + ADMIN_PASSWORD).digest();
const sign = s => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');
const makeToken = () => { const exp = String(Date.now() + 12 * 3600e3); return exp + '.' + sign(exp); };
function validToken(t) {
    const [exp, sig] = String(t || '').split('.');
    if (!exp || !sig || Number(exp) < Date.now()) return false;
    const a = Buffer.from(sig), b = Buffer.from(sign(exp));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function adminOnly(req, res, next) {
    const t = (req.headers.authorization || '').replace(/^Bearer /, '');
    if (!ADMIN_PASSWORD || !validToken(t)) return res.status(401).json({ error: 'Login karo' });
    next();
}

const fails = new Map();
app.post('/api/admin/login', (req, res) => {
    if (!ADMIN_PASSWORD) return res.status(503).json({ error: 'Server par ADMIN_PASSWORD set nahi hai' });
    const f = fails.get(req.ip) || { n: 0, t: Date.now() };
    if (Date.now() - f.t > 15 * 60e3) { f.n = 0; f.t = Date.now(); }
    if (f.n >= 5) return res.status(429).json({ error: 'Bahut attempts. 15 min baad try karo' });
    const h = s => crypto.createHash('sha256').update(String(s || '')).digest();
    if (!crypto.timingSafeEqual(h(req.body && req.body.password), h(ADMIN_PASSWORD))) {
        f.n++; fails.set(req.ip, f);
        return res.status(401).json({ error: 'Galat password' });
    }
    fails.delete(req.ip);
    res.json({ token: makeToken() });
});
app.get('/api/config', (req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.json(cfg); });
app.get('/api/admin/config', adminOnly, (req, res) => res.json({ config: cfg, stats }));
app.put('/api/admin/config', adminOnly, (req, res) => {
    cfg = cleanCfg(req.body || {});
    writeJson(CFG_FILE, cfg);
    res.json({ config: cfg });
});
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'admin.html')));

// Source files / secrets ko public hone se roko
app.use((req, res, next) => {
    if (/^\/(server\.js|package(-lock)?\.json|node_modules|data(\/|$)|\.)/i.test(req.path)) return res.status(404).end();
    next();
});
app.get('/sw.js', (req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Service-Worker-Allowed', '/');
    res.sendFile(__dirname + '/sw.js');
});
app.get('/ping', (req, res) => res.send('ok'));

// ---- SEO: dynamic site URL, robots, sitemap, llms.txt ----
app.use(['/admin', '/admin.html', '/api'], (req, res, next) => { res.setHeader('X-Robots-Tag', 'noindex, nofollow'); next(); });
const siteOf = req => (process.env.SITE_URL || (req.protocol + '://' + req.get('host'))).replace(/\/+$/, '');
const raw = {};
function templated(file, type) {
    return (req, res) => {
        if (!raw[file]) raw[file] = fs.readFileSync(path.join(__dirname, file), 'utf8');
        res.type(type).set('Cache-Control', 'no-cache').send(raw[file].split('__SITE_URL__').join(siteOf(req)));
    };
}
if (process.env.FRONTEND_URL) app.get(['/', '/index.html'], (req, res) => res.redirect(301, process.env.FRONTEND_URL));
app.get(['/', '/index.html'], templated('index.html', 'html'));
app.get('/llms.txt', templated('llms.txt', 'text/plain; charset=utf-8'));
app.get('/robots.txt', (req, res) => {
    res.type('text/plain').send('User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /api/\nDisallow: /download\n\nSitemap: ' + siteOf(req) + '/sitemap.xml\n');
});
app.get('/sitemap.xml', (req, res) => {
    const site = siteOf(req), day = fs.statSync(path.join(__dirname, 'index.html')).mtime.toISOString().slice(0, 10);
    const urls = [['/', '1.0'], ['/privacy.html', '0.3'], ['/terms.html', '0.3']];
    res.type('application/xml').send('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
        urls.map(([u, p]) => `  <url><loc>${site}${u}</loc><lastmod>${day}</lastmod><priority>${p}</priority></url>`).join('\n') + '\n</urlset>\n');
});
app.use(express.static(__dirname));

app.get('/download', async (req, res) => {
    if (!cfg.downloadsEnabled) return res.status(503).send(cfg.notice || 'Downloads are temporarily unavailable. Please try again later.');
    const videoUrl = req.query.url;
    const requestedQuality = req.query.quality || '360';
    
    if (!videoUrl) {
        return res.status(400).send("Link missing!");
    }

    const rapidApiHost = 'social-download-all-in-one.p.rapidapi.com';
    const rapidApiUrl = `https://${rapidApiHost}/v1/social/autolink`;

    // Aapki dono RapidAPI keys
    const apiKeys = envKeys.length ? envKeys : [
        'a79029a42amsh34dd30872ea2f85p183dcbjsn3e284363d40b', // API Key 1
        '5790f8a63dmsh9d28171653380fep1aa04fjsne748a9af912c'  // API Key 2
    ];

    let downloadUrl = "";
    let success = false;

    // Loop ke zariye ek-ek karke keys check hongi
    for (let i = 0; i < apiKeys.length; i++) {
        try {
            console.log(`Trying API Key Index: ${i}`);

            const apiResponse = await axios.post(rapidApiUrl, {
                url: videoUrl
            }, {
                headers: {
                    'x-rapidapi-key': apiKeys[i], 
                    'x-rapidapi-host': rapidApiHost,
                    'Content-Type': 'application/json'
                }
            });

            if (apiResponse.data) {
                if (apiResponse.data.medias && apiResponse.data.medias.length > 0) {
                    downloadUrl = apiResponse.data.medias[0].url;
                } else {
                    downloadUrl = apiResponse.data.url || apiResponse.data.link || apiResponse.data.download;
                }
            }

            if (downloadUrl) {
                success = true;
                break; // Link milte hi loop rok diya jayega
            }
        } catch (error) {
            console.warn(`API Key ${i} failed or limit reached. Switching to next API...`);
        }
    }

    if (!success || !downloadUrl) {
        bump('fail'); return res.status(404).send("Could not fetch this video. The link may be invalid, or the service limit has been reached. Please try again later.");
    }

    try {
        // Video stream download karke user ko bhejna
        const videoStream = await axios({
            method: 'get',
            url: downloadUrl,
            responseType: 'stream'
        });

        res.setHeader('Content-Disposition', `attachment; filename="Video_${requestedQuality}p.mp4"`);
        res.setHeader('Content-Type', 'video/mp4');
        if (videoStream.headers['content-length']) res.setHeader('Content-Length', videoStream.headers['content-length']);

        bump('ok');
        videoStream.data.pipe(res);

    } catch (streamError) {
        console.error("Stream Error:", streamError.message);
        bump('fail'); res.status(500).send("Server Error while streaming video!");
    }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`Server chal raha hai: http://localhost:${PORT}`);
    startSelfPing();
});

// ==========================================
// PREVENT RENDER SLEEP MODE (SELF-PING SYSTEM)
// ==========================================
function startSelfPing() {
    // Apni Render website ka exact URL
    const SITE_URL = process.env.RENDER_EXTERNAL_URL || 'https://yt-downloader-rt9h.onrender.com/';

    // Har 10 minute (600,000 ms) me self-request bhejega
    const INTERVAL = 10 * 60 * 1000;

    setInterval(() => {
        const protocol = SITE_URL.startsWith('https') ? https : http;

        protocol.get(SITE_URL, (res) => {
            console.log(`[Self-Ping Successful] Status Code: ${res.statusCode}`);
        }).on('error', (err) => {
            console.error(`[Self-Ping Error]: ${err.message}`);
        });
    }, INTERVAL);
}
