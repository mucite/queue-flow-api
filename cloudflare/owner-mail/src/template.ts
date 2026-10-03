/**
 * The one layout every Teraye email uses.
 *
 * Callers send content, not markup: a title, a lead line, label/value rows and
 * an optional button. This file owns how that looks, so every notice shares the
 * brand and a change here restyles them all.
 *
 * Email clients ignore <style> blocks and external CSS unevenly, so the layout
 * is tables with inline styles, and the logo is a coloured cell rather than an
 * image (Gmail does not render SVG and blocks remote images by default).
 */

export interface MailContent {
    /** Large heading inside the card */
    title: string;
    /** One or two sentences under the heading */
    intro?: string;
    /** Label/value pairs shown as a details table */
    rows?: [string, string][];
    /** Call to action, e.g. open the admin page */
    action?: { label: string; url: string };
    /** Small grey line under the card */
    note?: string;
}

const BRAND = {
    ink: '#0b1220',
    primary: '#0f766e',
    soft: '#f6f4ef',
    border: '#e7e5e4',
    muted: '#6b7280',
    font: "Manrope, 'Segoe UI', Helvetica, Arial, sans-serif",
};

const SITE_URL = 'https://teraye.com';

const escapeHtml = (value: string) =>
    value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

/** Only Teraye links become buttons; anything else is dropped. */
const safeUrl = (url: string) => {
    try {
        const parsed = new URL(url);
        return parsed.protocol === 'https:' && (parsed.hostname === 'teraye.com' || parsed.hostname.endsWith('.teraye.com'))
            ? parsed.toString()
            : null;
    } catch {
        return null;
    }
};

export const renderHtml = (content: MailContent): string => {
    const rows = (content.rows || [])
        .map(([label, value]) => `
              <tr>
                <td style="padding:10px 0;border-top:1px solid ${BRAND.border};color:${BRAND.muted};font-size:14px;width:40%;vertical-align:top;">${escapeHtml(label)}</td>
                <td style="padding:10px 0;border-top:1px solid ${BRAND.border};color:${BRAND.ink};font-size:14px;font-weight:600;vertical-align:top;">${escapeHtml(value)}</td>
              </tr>`)
        .join('');

    const actionUrl = content.action && safeUrl(content.action.url);
    const action = content.action && actionUrl
        ? `
          <tr>
            <td style="padding:8px 32px 32px;">
              <a href="${escapeHtml(actionUrl)}" style="display:inline-block;background:${BRAND.primary};color:#ffffff;text-decoration:none;font-weight:700;font-size:15px;padding:12px 22px;border-radius:10px;">${escapeHtml(content.action.label)}</a>
            </td>
          </tr>`
        : '';

    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<title>${escapeHtml(content.title)}</title>
</head>
<body style="margin:0;padding:0;background:${BRAND.soft};font-family:${BRAND.font};">
  <div style="display:none;max-height:0;overflow:hidden;">${escapeHtml(content.intro || content.title)}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${BRAND.soft};">
    <tr>
      <td align="center" style="padding:32px 16px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">
          <tr>
            <td style="padding:0 4px 20px;">
              <table role="presentation" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="width:36px;height:36px;background:${BRAND.primary};border-radius:9px;color:#ffffff;font-size:22px;font-weight:700;text-align:center;line-height:36px;">ተ</td>
                  <td style="padding-left:10px;color:${BRAND.ink};font-size:20px;font-weight:800;letter-spacing:-0.2px;">Teraye</td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="background:#ffffff;border:1px solid ${BRAND.border};border-top:4px solid ${BRAND.primary};border-radius:16px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="padding:28px 32px 8px;">
                    <h1 style="margin:0 0 8px;color:${BRAND.ink};font-size:22px;line-height:1.3;">${escapeHtml(content.title)}</h1>
                    ${content.intro ? `<p style="margin:0 0 16px;color:#374151;font-size:15px;line-height:1.55;">${escapeHtml(content.intro)}</p>` : ''}
                  </td>
                </tr>
                ${rows ? `
                <tr>
                  <td style="padding:0 32px 16px;">
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}
                    </table>
                  </td>
                </tr>` : ''}
                ${action}
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:20px 4px 0;color:${BRAND.muted};font-size:12px;line-height:1.5;">
              ${content.note ? `${escapeHtml(content.note)}<br>` : ''}
              Sent by <a href="${SITE_URL}" style="color:${BRAND.muted};">teraye.com</a> to the platform owner.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
};

/** Plain-text twin for clients that do not show HTML, and for spam scoring. */
export const renderText = (content: MailContent): string => {
    const lines = [content.title, ''];
    if (content.intro) lines.push(content.intro, '');
    for (const [label, value] of content.rows || []) lines.push(`${label}: ${value}`);
    const actionUrl = content.action && safeUrl(content.action.url);
    if (content.action && actionUrl) lines.push('', `${content.action.label}: ${actionUrl}`);
    lines.push('', '--', 'Teraye · teraye.com');
    if (content.note) lines.push(content.note);
    return lines.join('\n');
};
