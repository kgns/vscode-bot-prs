// Generates the Source Control title bar icons: resources/count/{light,dark}/{0..10}.svg.
// 0 is the plain pull request glyph. 1-9 add a round count badge in the top
// right and 10 a wider "9+" badge; the badge covers about a third of the icon
// so the digits stay readable at 16 px and the glyph stays recognisable.
// Menu icons are plain images, so colours are fixed here and each theme gets
// its own glyph colour.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const THEMES = {
  light: { glyph: '#424242' },
  dark: { glyph: '#C5C5C5' },
};
// Orange marks the count as something to deal with without looking like the
// red used for failed checks. White text on it has a contrast ratio of 4.3.
const BADGE_BACKGROUND = '#D9480F';
const BADGE_FOREGROUND = '#FFFFFF';
const FONT = "-apple-system, 'Segoe UI', Ubuntu, Arial, sans-serif";

/** Badge geometry: centre and radius of the round badge, width of the "9+" pill. */
const BADGE = { cx: 10.5, cy: 5.5, r: 5.5, fontSize: 8.6, pillWidth: 11, pillFontSize: 7 };

/**
 * Pull request glyph: a branch line on the left and, on the right, a line that
 * bends back towards it with an arrow head. With a badge, the badge covers the
 * top right, so only the part of the right line below it is drawn.
 */
function glyph(color, withBadge) {
  const left = withBadge ? 3 : 4;
  const right = withBadge ? 10.5 : 11.5;
  const rightLine = withBadge
    ? `<path d="M${right} 11.4V11.2"/>`
    : `<path d="M${right} 11.4V6.5a2 2 0 0 0-2-2H7"/><path d="M8.6 2.9 7 4.5l1.6 1.6"/>`;
  return [
    `<g fill="none" stroke="${color}" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round">`,
    `<circle cx="${left}" cy="3" r="1.6"/>`,
    `<circle cx="${left}" cy="13" r="1.6"/>`,
    `<path d="M${left} 4.6v6.8"/>`,
    `<circle cx="${right}" cy="13" r="1.6"/>`,
    rightLine,
    '</g>',
  ].join('');
}

function badge(label) {
  const wide = label.length > 1;
  const shape = wide
    ? `<rect x="${16 - BADGE.pillWidth}" y="${BADGE.cy - BADGE.r}" width="${BADGE.pillWidth}" height="${2 * BADGE.r}" rx="${BADGE.r}" fill="${BADGE_BACKGROUND}"/>`
    : `<circle cx="${BADGE.cx}" cy="${BADGE.cy}" r="${BADGE.r}" fill="${BADGE_BACKGROUND}"/>`;
  const x = wide ? 16 - BADGE.pillWidth / 2 : BADGE.cx;
  const fontSize = wide ? BADGE.pillFontSize : BADGE.fontSize;
  return (
    shape +
    `<text x="${x}" y="${BADGE.cy}" dy="0.36em" text-anchor="middle" font-family="${FONT}"` +
    ` font-size="${fontSize}" font-weight="700" fill="${BADGE_FOREGROUND}">${label}</text>`
  );
}

for (const [theme, { glyph: color }] of Object.entries(THEMES)) {
  const dir = join(root, 'resources', 'count', theme);
  mkdirSync(dir, { recursive: true });
  for (let count = 0; count <= 10; count++) {
    const body = glyph(color, count !== 0) + (count === 0 ? '' : badge(count === 10 ? '9+' : String(count)));
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">${body}</svg>\n`;
    writeFileSync(join(dir, `${count}.svg`), svg);
  }
}

console.log('Wrote resources/count/{light,dark}/{0..10}.svg');
