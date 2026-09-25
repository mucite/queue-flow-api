import { Request, Response } from 'express';
import mongoose from 'mongoose';
import Appointment from '../models/Appointment.js';
import Service from '../models/Service.js';

/**
 * The embeddable booking widget behind teraye.com/api/embed/<slug>.
 *
 * A partner pastes one <script> tag; it injects an iframe pointing at this
 * controller. Three things about that arrangement drive the whole design:
 *
 * 1. Framing can be limited per service, and that list lives in the
 *    database, so the policy has to be generated per request. That rules out
 *    static headers in vercel.json, which is why this is served by the API
 *    rather than by the frontend. It also rules out X-Frame-Options, which can
 *    only say DENY or SAMEORIGIN — it has no allow-list form. CSP
 *    frame-ancestors is the only header that can express this, so the
 *    X-Frame-Options that helmet sets globally is cleared on these responses.
 *    Leaving both in place would have let the stricter one win and blocked
 *    every partner.
 *
 * 2. With no sites listed, any website may show the widget, so pasting the
 *    snippet is all a provider has to do. It carries only public queue
 *    numbers and a link that opens in a new tab. Listing sites limits it to
 *    those. Unknown or inactive slugs get the same 404 whatever is asked.
 *
 * 3. This is a public page on somebody else's website, so it gets its own
 *    minimal payload instead of reusing /public/queue. That endpoint returns
 *    waiting customers' first and father names, which is reasonable for a
 *    display screen inside the venue and not reasonable on the open web. The
 *    widget shows a number now serving and a count waiting, and no identities
 *    ever leave the building.
 */

/** Only ACTIVE, undeleted, listable services can be embedded. */
const EMBEDDABLE_FILTER = {
    status: 'ACTIVE' as const,
    isActive: true,
    deletedAt: null,
};

const SLUG_SHAPE = /^[a-z0-9-]{1,120}$/;

const PUBLIC_SITE = (process.env.PUBLIC_SITE_URL || 'https://teraye.com').replace(/\/+$/, '');

/**
 * Origins are echoed into a CSP header and into HTML, so they are validated on
 * the way in and re-validated here. Anything that is not a bare scheme+host is
 * dropped rather than trusted: a stored value with a space or a semicolon in it
 * could otherwise end the directive and append another.
 */
const ORIGIN_SHAPE = /^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/i;

const safeOrigins = (origins?: string[]) =>
    (origins ?? []).map(o => String(o).trim().toLowerCase()).filter(o => ORIGIN_SHAPE.test(o));

/** Text from the database reaches the widget's HTML, so it is escaped, not interpolated raw. */
const escapeHtml = (value: unknown) =>
    String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

/** Today's serving number and waiting count for one service. No identities. */
const buildSummary = async (serviceId: mongoose.Types.ObjectId) => {
    // Day boundaries in EAT, matching how appointments are stored. Deriving
    // "today" in UTC would query the previous day between 00:00 and 03:00 EAT.
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Addis_Ababa' }).format(new Date());
    const startOfDay = new Date(`${today}T00:00:00.000+03:00`).toISOString();
    const endOfDay = new Date(`${today}T23:59:59.999+03:00`).toISOString();

    const counts = await Appointment.aggregate([
        {
            $match: {
                serviceId,
                status: { $in: ['WAITING', 'SERVING'] },
                appointmentDate: { $gte: startOfDay, $lte: endOfDay },
            },
        },
        { $group: { _id: '$status', count: { $sum: 1 }, lastNumber: { $max: '$queueNumber' } } },
    ]);

    const serving = counts.find(c => c._id === 'SERVING');
    const waiting = counts.find(c => c._id === 'WAITING');

    return {
        nowServing: serving?.lastNumber ?? null,
        waitingCount: waiting?.count ?? 0,
    };
};

const findEmbeddable = async (slugParam: unknown) => {
    const slug = String(slugParam ?? '');
    if (!SLUG_SHAPE.test(slug)) return null;
    return Service.findOne({ ...EMBEDDABLE_FILTER, publicSlug: slug })
        .select('_id name providerName publicSlug embedAllowedOrigins')
        .lean();
};

/**
 * GET /api/embed/:slug/summary
 *
 * Read by the iframe, which is same-origin with this API, so it needs no CORS
 * grant. Deliberately not a general-purpose public endpoint.
 */
export const getEmbedSummary = async (req: Request, res: Response) => {
    try {
        const service = await findEmbeddable(req.params.slug);
        if (!service) return res.status(404).json({ message: 'Not found' });

        const summary = await buildSummary(service._id as mongoose.Types.ObjectId);
        res.set('Cache-Control', 'public, max-age=15');
        res.json({
            serviceName: service.name,
            providerName: service.providerName ?? '',
            bookUrl: `${PUBLIC_SITE}/p/${service.publicSlug}`,
            ...summary,
        });
    } catch (error) {
        console.error('[Embed] summary failed:', error);
        res.status(500).json({ message: 'Failed to load widget' });
    }
};

/**
 * GET /api/embed/:slug — the framed page itself.
 *
 * Self-contained: no bundle, no framework, no external requests. A widget that
 * pulled the app's JavaScript onto a partner's page would cost them hundreds of
 * kilobytes to render two numbers.
 */
export const getEmbedFrame = async (req: Request, res: Response) => {
    try {
        const service = await findEmbeddable(req.params.slug);
        const allowed = safeOrigins(service?.embedAllowedOrigins);

        // X-Frame-Options has no allow-list form, and helmet sets it globally.
        // Left in place it would override the policy below.
        res.removeHeader('X-Frame-Options');

        if (!service) {
            res.set('Content-Security-Policy', "frame-ancestors 'none'");
            return res.status(404).type('html').send(
                '<!doctype html><meta charset="utf-8"><title>Unavailable</title>' +
                '<p style="font:14px system-ui;color:#6b7280;margin:16px">This booking widget is not available.</p>'
            );
        }

        res.set('Content-Security-Policy', [
            "default-src 'none'",
            "style-src 'unsafe-inline'",
            "script-src 'unsafe-inline'",
            "connect-src 'self'",
            // Any website may show it unless the business listed its own sites.
            // The frame holds only public queue numbers and a link that opens
            // in a new tab, so an open default costs little and means pasting
            // the snippet is enough.
            // Teraye itself is always allowed, so the dashboard preview works.
            `frame-ancestors ${allowed.length > 0 ? [...allowed, new URL(PUBLIC_SITE).origin].join(' ') : '*'}`,
        ].join('; '));
        res.set('Cache-Control', 'public, max-age=60');
        // The theme belongs to the page doing the embedding, not to the
        // visitor's operating system. A light partner site with a dark widget
        // pasted into it looks broken, so light is the default and the partner
        // opts in to anything else.
        const themeParam = String(req.query.theme ?? 'light');
        const theme: Theme = themeParam === 'dark' || themeParam === 'auto' ? themeParam : 'light';
        res.type('html').send(renderFrame(service, theme));
    } catch (error) {
        console.error('[Embed] frame failed:', error);
        res.status(500).type('html').send('<!doctype html><title>Error</title>');
    }
};

type Theme = 'light' | 'dark' | 'auto';

const DARK_TOKENS = '--bg:#111827; --fg:#f9fafb; --muted:#9ca3af; --line:#374151; --accent:#10b981;';

/** Only 'auto' defers to the visitor; the other two are fixed. */
const themeCss = (theme: Theme) =>
    theme === 'dark'
        ? `:root { ${DARK_TOKENS} }`
        : theme === 'auto'
            ? `@media (prefers-color-scheme: dark) { :root { ${DARK_TOKENS} } }`
            : '';

function renderFrame(service: { name?: string; providerName?: string; publicSlug?: string }, theme: Theme = 'light') {
    const title = escapeHtml(service.providerName || service.name);
    const subtitle = escapeHtml(service.name);
    const slug = encodeURIComponent(String(service.publicSlug));
    const bookUrl = `${PUBLIC_SITE}/p/${slug}`;

    // The height is reported to the parent so the host page can size the iframe
    // to its content instead of guessing and leaving a gap or a scrollbar.
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>
  :root { color-scheme: ${theme === 'auto' ? 'light dark' : theme};
          --bg:#fff; --fg:#111827; --muted:#6b7280; --line:#e5e7eb; --accent:#047857; }
  ${themeCss(theme)}
  * { box-sizing: border-box; }
  body { margin:0; font:15px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;
         color:var(--fg); background:var(--bg); }
  .card { border:1px solid var(--line); border-radius:14px; padding:16px; }
  .name { font-weight:600; font-size:15px; }
  .sub { color:var(--muted); font-size:13px; margin-top:2px; }
  .stats { display:flex; gap:20px; margin:14px 0; }
  .n { font-size:24px; font-weight:700; font-variant-numeric:tabular-nums; }
  .k { color:var(--muted); font-size:12px; text-transform:uppercase; letter-spacing:.04em; }
  a.cta { display:block; text-align:center; background:var(--accent); color:#fff;
          text-decoration:none; font-weight:600; padding:11px; border-radius:10px; min-height:44px; }
  a.cta:hover { filter:brightness(1.08); }
  .by { text-align:center; margin-top:8px; font-size:11px; color:var(--muted); }
  .by a { color:inherit; }
</style></head>
<body>
  <div class="card">
    <div class="name">${title}</div>
    <div class="sub">${subtitle}</div>
    <div class="stats">
      <div><div class="n" id="serving">—</div><div class="k">Now serving</div></div>
      <div><div class="n" id="waiting">—</div><div class="k">Waiting</div></div>
    </div>
    <a class="cta" href="${bookUrl}" target="_blank" rel="noopener">Book your turn</a>
    <div class="by">Powered by <a href="${PUBLIC_SITE}" target="_blank" rel="noopener">Teraye</a></div>
  </div>
<script>
(function () {
  var slug = ${JSON.stringify(String(service.publicSlug))};
  function paint(d) {
    document.getElementById('serving').textContent = d.nowServing == null ? '—' : '#' + d.nowServing;
    document.getElementById('waiting').textContent = d.waitingCount;
  }
  function load() {
    fetch('/api/embed/' + encodeURIComponent(slug) + '/summary', { credentials: 'omit' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) { if (d) paint(d); })
      .catch(function () {});
  }
  function reportHeight() {
    parent.postMessage({ terayeEmbed: 'height', slug: slug,
      height: document.documentElement.scrollHeight }, '*');
  }
  load();
  reportHeight();
  // Polling, not SSE: a widget sits on pages that stay open for hours, and an
  // idle open connection per visitor is a cost the partner never agreed to.
  setInterval(load, 30000);
  addEventListener('resize', reportHeight);
})();
</script>
</body></html>`;
}

/**
 * GET /api/embed/:slug/widget.js — the one line a partner pastes.
 *
 * Served to anyone: a script tag cannot be origin-restricted, and there is
 * nothing to protect here. Whether the iframe it builds is allowed to render is
 * decided by frame-ancestors on the frame itself.
 */
export const getEmbedLoader = async (req: Request, res: Response) => {
    const slug = String(req.params.slug ?? '');
    if (!SLUG_SHAPE.test(slug)) {
        res.type('js').status(404).send('/* unknown widget */');
        return;
    }

    const src = `${req.protocol}://${req.get('host')}/api/embed/${encodeURIComponent(slug)}`;
    res.set('Cache-Control', 'public, max-age=300');
    // The mount starts hidden and is revealed only once the frame reports its
    // height. A site not on a business's list (when it keeps one) has its frame refused by the
    // browser, and that refusal is silent to the embedding page — shipping a
    // visible box first left a blank hole on the partner's site with no way to
    // know it should be cleaned up. Nothing arriving is the signal: the mount
    // removes itself and the page looks as though the widget was never there.
    res.type('js').send(`(function(){
  var slug = ${JSON.stringify(slug)};
  var s = document.currentScript;
  var theme = (s && s.getAttribute('data-theme')) || 'light';
  if (theme !== 'dark' && theme !== 'auto') theme = 'light';
  // Collapsed to nothing rather than display:none. A hidden iframe is never
  // loaded by the browser, so hiding it that way meant the frame never ran,
  // never reported a height, and the give-up timer below removed a widget that
  // was perfectly allowed to render.
  var mount = document.createElement('div');
  mount.style.cssText = 'max-width:340px;height:0;overflow:hidden';
  var f = document.createElement('iframe');
  f.src = ${JSON.stringify(src)} + '?theme=' + encodeURIComponent(theme);
  f.title = 'Book your turn';
  f.style.cssText = 'width:100%;border:0;height:210px;display:block;transition:height .15s';
  f.setAttribute('scrolling', 'no');
  mount.appendChild(f);
  (s && s.parentNode ? s.parentNode.insertBefore(mount, s) : document.body.appendChild(mount));

  var shown = false;
  var giveUp = setTimeout(function () {
    if (!shown && mount.parentNode) mount.parentNode.removeChild(mount);
  }, 4000);

  addEventListener('message', function (e) {
    var d = e.data;
    if (!d || d.terayeEmbed !== 'height' || d.slug !== slug) return;
    if (e.source !== f.contentWindow) return;
    var h = Number(d.height);
    if (!(h > 40 && h < 2000)) return;
    if (!shown) { shown = true; clearTimeout(giveUp); mount.style.height = 'auto'; mount.style.overflow = 'visible'; }
    f.style.height = h + 'px';
  });
})();`);
};
