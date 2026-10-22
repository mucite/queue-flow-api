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
    // Not booked directly (a clinic's lab or pharmacy): no public page of its own
    onlineBookingEnabled: { $ne: false },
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

const MAX_SERVICES = 10;

/** "a" or "a,b,c": valid, de-duplicated, at most MAX_SERVICES; null if anything is off. */
const parseSlugs = (slugParam: unknown): string[] | null => {
    const parts = String(slugParam ?? '').split(',').map(p => p.trim()).filter(Boolean);
    if (parts.length === 0 || parts.length > MAX_SERVICES || !parts.every(p => SLUG_SHAPE.test(p))) return null;
    return [...new Set(parts)];
};

type Embeddable = { _id: unknown; name?: string; providerName?: string; publicSlug?: string; providerUserId?: unknown; embedAllowedOrigins?: string[] };

/**
 * The services behind one widget, in the order asked for. Several services
 * only combine when they belong to the same business: anything from another
 * business in the list is dropped, so a slug cannot borrow someone else's box.
 */
const findEmbeddables = async (slugParam: unknown): Promise<Embeddable[]> => {
    const slugs = parseSlugs(slugParam);
    if (!slugs) return [];
    const found = await Service.find({ ...EMBEDDABLE_FILTER, publicSlug: { $in: slugs } })
        .select('_id name providerName publicSlug providerUserId embedAllowedOrigins')
        .lean<Embeddable[]>();
    const bySlug = new Map(found.map(sv => [sv.publicSlug, sv]));
    const ordered = slugs.map(sl => bySlug.get(sl)).filter((sv): sv is Embeddable => !!sv);
    if (ordered.length === 0) return [];
    const owner = String(ordered[0].providerUserId);
    return ordered.filter(sv => String(sv.providerUserId) === owner);
};

/**
 * Who may frame this box. Open (any site) unless a service in it is limited
 * to listed websites; then only those, plus Teraye for the dashboard preview,
 * so a combined box never shows a limited service somewhere it may not go.
 */
const frameAncestorsFor = (services: Embeddable[]) => {
    const limited = services.map(sv => safeOrigins(sv.embedAllowedOrigins)).filter(list => list.length > 0);
    if (limited.length === 0) return '*';
    return [...new Set([...limited.flat(), new URL(PUBLIC_SITE).origin])].join(' ');
};

/**
 * GET /api/embed/:slug/summary
 *
 * Read by the iframe, which is same-origin with this API, so it needs no CORS
 * grant. Deliberately not a general-purpose public endpoint.
 */
export const getEmbedSummary = async (req: Request, res: Response) => {
    try {
        const services = await findEmbeddables(req.params.slug);
        if (services.length === 0) return res.status(404).json({ message: 'Not found' });

        const rows = await Promise.all(services.map(async sv => ({
            slug: sv.publicSlug,
            serviceName: sv.name,
            bookUrl: `${PUBLIC_SITE}/p/${sv.publicSlug}`,
            ...(await buildSummary(sv._id as mongoose.Types.ObjectId)),
        })));
        res.set('Cache-Control', 'public, max-age=15');
        res.json({
            providerName: services[0].providerName ?? '',
            services: rows,
            // Single-service fields kept for frames rendered before the list existed
            ...(rows.length === 1 && { serviceName: rows[0].serviceName, bookUrl: rows[0].bookUrl, nowServing: rows[0].nowServing, waitingCount: rows[0].waitingCount }),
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
        const services = await findEmbeddables(req.params.slug);

        // X-Frame-Options has no allow-list form, and helmet sets it globally.
        // Left in place it would override the policy below.
        res.removeHeader('X-Frame-Options');

        if (services.length === 0) {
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
            `frame-ancestors ${frameAncestorsFor(services)}`,
        ].join('; '));
        res.set('Cache-Control', 'public, max-age=60');
        // The theme belongs to the page doing the embedding, not to the
        // visitor's operating system. A light partner site with a dark widget
        // pasted into it looks broken, so light is the default and the partner
        // opts in to anything else.
        const themeParam = String(req.query.theme ?? 'light');
        const theme: Theme = themeParam === 'dark' || themeParam === 'auto' ? themeParam : 'light';
        // The frame reports back under the exact list the page asked for, even
        // when some of it was dropped (pending, other business), or the page
        // would not recognise the message and remove the box
        const requested = (parseSlugs(req.params.slug) ?? []).join(',');
        res.type('html').send(services.length === 1 && requested === services[0].publicSlug
            ? renderFrame(services[0], theme)
            : renderMultiFrame(services, theme, requested));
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

/** One card for several services of the same business: a row each with its own Book button. */
function renderMultiFrame(services: Embeddable[], theme: Theme = 'light', requested = services.map(sv => String(sv.publicSlug)).join(',')) {
    const title = escapeHtml(services[0].providerName || services[0].name);
    const slugList = requested;
    const rows = services.map((sv, i) => `
      <div class="row">
        <div class="info">
          <div class="svc">${escapeHtml(sv.name)}</div>
          <div class="nums"><span id="s${i}">—</span> <span class="k">now serving</span> · <span id="w${i}">—</span> <span class="k">waiting</span></div>
        </div>
        <a class="book" href="${PUBLIC_SITE}/p/${encodeURIComponent(String(sv.publicSlug))}" target="_blank" rel="noopener">Book</a>
      </div>`).join('');
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>
  :root { color-scheme: ${theme === 'auto' ? 'light dark' : theme};
          --bg:#fff; --fg:#111827; --muted:#6b7280; --line:#e5e7eb; --accent:#047857; }
  ${themeCss(theme)}
  * { box-sizing: border-box; }
  html, body { background:transparent; }
  body { margin:0; font:15px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif; color:var(--fg); }
  .card { border:1px solid var(--line); border-radius:14px; padding:14px 16px; background:var(--bg); }
  .name { font-weight:600; font-size:15px; margin-bottom:4px; }
  .row { display:flex; align-items:center; gap:12px; padding:10px 0; border-top:1px solid var(--line); }
  .row:first-of-type { border-top:0; }
  .info { flex:1; min-width:0; }
  .svc { font-weight:600; font-size:14px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .nums { font-size:13px; font-variant-numeric:tabular-nums; }
  .nums span[id] { font-weight:700; }
  .k { color:var(--muted); font-size:12px; }
  a.book { flex:none; background:var(--accent); color:#fff; text-decoration:none; font-weight:600;
           font-size:14px; padding:9px 16px; border-radius:10px; min-height:40px; display:inline-flex; align-items:center; }
  a.book:hover { filter:brightness(1.08); }
  .by { text-align:center; margin-top:6px; font-size:11px; color:var(--muted); }
  .by a { color:inherit; }
</style></head>
<body>
  <div class="card">
    <div class="name">${title}</div>
    ${rows}
    <div class="by">Powered by <a href="${PUBLIC_SITE}" target="_blank" rel="noopener">Teraye</a></div>
  </div>
<script>
(function () {
  var slug = ${JSON.stringify(slugList)};
  var card = document.querySelector('.card');
  function paint(d) {
    (d.services || []).forEach(function (row, i) {
      var s = document.getElementById('s' + i), w = document.getElementById('w' + i);
      if (s) s.textContent = row.nowServing == null ? '—' : String(row.nowServing);
      if (w) w.textContent = row.waitingCount;
    });
  }
  function load() {
    fetch('/api/embed/' + encodeURIComponent(slug) + '/summary', { credentials: 'omit' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) { if (d) paint(d); })
      .catch(function () {});
  }
  function reportHeight() {
    parent.postMessage({ terayeEmbed: 'height', slug: slug,
      height: Math.ceil(card.getBoundingClientRect().height) }, '*');
  }
  load();
  reportHeight();
  setInterval(load, 30000);
  addEventListener('resize', reportHeight);
  if (window.ResizeObserver) new ResizeObserver(reportHeight).observe(card);
})();
</script>
</body></html>`;
}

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
  /* Transparent page so the host site shows behind the card's rounded corners */
  html, body { background:transparent; }
  body { margin:0; font:15px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif; color:var(--fg); }
  .card { border:1px solid var(--line); border-radius:14px; padding:16px; background:var(--bg); }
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
  /* Wide spaces (full-width option): details left, button right */
  @media (min-width: 560px) {
    .card { display:grid; grid-template-columns:1fr auto; column-gap:24px; align-items:center; }
    .stats { margin:10px 0 0; }
    a.cta { grid-column:2; grid-row:1 / span 3; padding:12px 28px; }
    .by { grid-column:1 / -1; text-align:left; }
  }
</style></head>
<body>
  <div class="card">
    <div class="name">${title}</div>
    <div class="sub">${subtitle}</div>
    <div class="stats">
      <div><div class="n" id="serving">—</div><div class="k">Now serving</div></div>
      <div><div class="n" id="waiting">—</div><div class="k">Waiting</div></div>
    </div>
    <a class="cta" href="${bookUrl}" target="_blank" rel="noopener">Book Appointment</a>
    <div class="by">Powered by <a href="${PUBLIC_SITE}" target="_blank" rel="noopener">Teraye</a></div>
  </div>
<script>
(function () {
  var slug = ${JSON.stringify(String(service.publicSlug))};
  function paint(d) {
    document.getElementById('serving').textContent = d.nowServing == null ? '—' : String(d.nowServing);
    document.getElementById('waiting').textContent = d.waitingCount;
  }
  function load() {
    fetch('/api/embed/' + encodeURIComponent(slug) + '/summary', { credentials: 'omit' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) { if (d) paint(d); })
      .catch(function () {});
  }
  // The card's own height: the document's is never less than the frame, so
  // the frame could grow but never shrink back (e.g. the wide layout)
  var card = document.querySelector('.card');
  function reportHeight() {
    parent.postMessage({ terayeEmbed: 'height', slug: slug,
      height: Math.ceil(card.getBoundingClientRect().height) }, '*');
  }
  load();
  reportHeight();
  // Polling, not SSE: a widget sits on pages that stay open for hours, and an
  // idle open connection per visitor is a cost the partner never agreed to.
  setInterval(load, 30000);
  addEventListener('resize', reportHeight);
  if (window.ResizeObserver) new ResizeObserver(reportHeight).observe(card);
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
    const slugs = parseSlugs(req.params.slug);
    const slug = slugs ? slugs.join(',') : '';
    if (!slugs) {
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
  var src = ${JSON.stringify(src)};
  var s = document.currentScript;
  var attr = function (name) { return (s && s.getAttribute(name)) || ''; };
  var theme = attr('data-theme');
  if (theme !== 'dark' && theme !== 'auto') theme = 'light';
  // Where it goes: "inline" (default, where the tag is or inside data-target),
  // or a floating "Book Appointment" button in a bottom corner.
  var position = attr('data-position');
  var floating = position === 'bottom-right' || position === 'bottom-left';
  var full = attr('data-width') === 'full';
  var label = attr('data-label') || 'Book Appointment';

  var f = document.createElement('iframe');
  f.src = src + '?theme=' + encodeURIComponent(theme);
  f.title = label;
  f.setAttribute('scrolling', 'no');
  f.style.cssText = 'width:100%;border:0;height:210px;display:block;transition:height .15s;background:transparent';

  var shown = false;
  var mount, button, panel;

  if (!floating) {
    // Collapsed to nothing rather than display:none: a hidden iframe is not
    // loaded, so it would never report a height and the timer below would
    // remove a widget that was allowed to render.
    mount = document.createElement('div');
    mount.style.cssText = (full ? 'width:100%' : 'width:100%;max-width:340px') + ';height:0;overflow:hidden';
    mount.appendChild(f);
    var target = attr('data-target') ? document.querySelector(attr('data-target')) : null;
    if (target) target.appendChild(mount);
    else if (s && s.parentNode) s.parentNode.insertBefore(mount, s);
    else document.body.appendChild(mount);
  } else {
    var side = position === 'bottom-left' ? 'left' : 'right';
    panel = document.createElement('div');
    // Loaded straight away but invisible, so the button only appears once the
    // widget is known to work on this site
    panel.style.cssText = 'position:fixed;' + side + ':16px;bottom:84px;width:340px;max-width:calc(100vw - 32px);' +
      'z-index:2147483000;background:transparent;border-radius:14px;overflow:hidden;box-shadow:0 12px 40px rgba(0,0,0,.18);' +
      'visibility:hidden;opacity:0;transform:translateY(8px);transition:opacity .15s,transform .15s';
    var close = document.createElement('button');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close');
    close.textContent = '×';
    close.style.cssText = 'position:absolute;top:6px;' + (side === 'left' ? 'left' : 'right') + ':auto;right:6px;width:28px;height:28px;' +
      'border:0;border-radius:999px;background:rgba(0,0,0,.06);color:#374151;font:18px/28px system-ui;cursor:pointer;z-index:1';
    panel.appendChild(close);
    panel.appendChild(f);
    button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.setAttribute('aria-expanded', 'false');
    button.style.cssText = 'position:fixed;' + side + ':16px;bottom:max(16px, env(safe-area-inset-bottom));z-index:2147483000;' +
      'display:none;padding:14px 20px;border:0;border-radius:999px;background:#047857;color:#fff;' +
      'font:600 15px/1 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;box-shadow:0 8px 24px rgba(4,120,87,.35);cursor:pointer';
    var open = false;
    var setOpen = function (v) {
      open = v;
      button.setAttribute('aria-expanded', String(v));
      panel.style.visibility = v ? 'visible' : 'hidden';
      panel.style.opacity = v ? '1' : '0';
      panel.style.transform = v ? 'none' : 'translateY(8px)';
    };
    button.addEventListener('click', function () { setOpen(!open); });
    close.addEventListener('click', function () { setOpen(false); });
    addEventListener('keydown', function (e) { if (e.key === 'Escape' && open) setOpen(false); });
    document.body.appendChild(panel);
    document.body.appendChild(button);
  }

  // Nothing arriving means the frame was refused (not allowed on this site) or
  // failed; everything is removed so the page looks untouched.
  var giveUp = setTimeout(function () {
    if (shown) return;
    [mount, panel, button].forEach(function (el) { if (el && el.parentNode) el.parentNode.removeChild(el); });
  }, 4000);

  addEventListener('message', function (e) {
    var d = e.data;
    if (!d || d.terayeEmbed !== 'height' || d.slug !== slug) return;
    if (e.source !== f.contentWindow) return;
    var h = Number(d.height);
    if (!(h > 40 && h < 2000)) return;
    if (!shown) {
      shown = true;
      clearTimeout(giveUp);
      if (mount) { mount.style.height = 'auto'; mount.style.overflow = 'visible'; }
      if (button) button.style.display = 'block';
    }
    f.style.height = h + 'px';
  });
})();`);
};
