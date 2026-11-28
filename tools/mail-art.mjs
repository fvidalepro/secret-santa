// Renders the e-mail banners (docs/mail/*.png) from the drawings in index.html, with headless Chrome.
// Run: node tools/mail-art.mjs   (then ./build.sh is not needed: docs/mail is published as is)
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const src = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const houseAt = src.indexOf('function houseSVG');
const art = src.slice(src.indexOf('  const ELVES = ['), src.indexOf('\n  }\n', houseAt) + 4);
const { elfSVG, santaSVG, houseSVG } = new Function(`${art}; return { elfSVG, santaSVG, houseSVG };`)();

// Deterministic sprinkle of stars and snowflakes.
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const stars = Array.from({ length: 34 }, () => `<circle cx="${(rnd() * 600).toFixed(1)}" cy="${(rnd() * 150).toFixed(1)}" r="${(0.6 + rnd() * 1.1).toFixed(2)}" fill="#fff" opacity="${(0.35 + rnd() * 0.5).toFixed(2)}"/>`).join('');
const flakes = Array.from({ length: 46 }, () => `<circle cx="${(rnd() * 600).toFixed(1)}" cy="${(rnd() * 250).toFixed(1)}" r="${(1.2 + rnd() * 2.2).toFixed(2)}" fill="#f6f3ee" opacity="${(0.45 + rnd() * 0.45).toFixed(2)}"/>`).join('');
const garland = (() => {
  const cols = ['#ff5a64', '#ffcf6b', '#4fc28a', '#6fa8ff'];
  let s = '<path d="M-10 6 Q75 34 150 10 Q225 34 300 10 Q375 34 450 10 Q525 34 610 6" stroke="#135638" stroke-width="3" fill="none"/>';
  for (let i = 0; i < 24; i++) {
    const x = 6 + i * 25.5, seg = (x % 150) / 150, y = 8 + Math.sin(seg * Math.PI) * 15;
    s += `<circle cx="${x.toFixed(1)}" cy="${(y + 5).toFixed(1)}" r="5" fill="${cols[i % 4]}" filter="url(#mglow)"/>`;
  }
  return s;
})();

const bubble = (inner) => `<g transform="translate(470 34)">
  <path d="M0 22 a22 22 0 1 1 44 0 a22 22 0 0 1 -30 20 l-12 8 l4 -12 a22 22 0 0 1 -6 -16z" fill="#ffcf6b"/>${inner}</g>`;
const ICON = {
  gift: `<rect x="10" y="16" width="24" height="18" rx="2" fill="#c8323c"/><rect x="8" y="11" width="28" height="7" rx="2" fill="#e0454f"/><rect x="20" y="11" width="4" height="23" fill="#1f7a52"/><path d="M22 11 q-8 -9 -11 -2 q3 3 11 2 q8 1 11 -2 q-3 -7 -11 2z" fill="#1f7a52"/>`,
  secret: `<text x="22" y="34" text-anchor="middle" font-family="Mountains of Christmas, Georgia, serif" font-weight="700" font-size="30" fill="#8f1f28">?</text>`,
  letter: `<rect x="8" y="12" width="28" height="20" rx="3" fill="#f6f3ee"/><path d="M8 14 l14 10 l14 -10" stroke="#c8323c" stroke-width="2.4" fill="none" stroke-linejoin="round"/><path d="M19 22 a3 3 0 0 1 6 0 l-3 4z" fill="#c8323c"/>`,
};

function banner(character, icon) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 260" width="600" height="260">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2c4478"/><stop offset=".7" stop-color="#182647"/><stop offset="1" stop-color="#0f1a33"/></linearGradient>
    <filter id="mglow" x="-80%" y="-80%" width="260%" height="260%"><feGaussianBlur stdDeviation="2.5" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
  </defs>
  <rect width="600" height="260" fill="url(#sky)"/>
  ${stars}
  <circle cx="60" cy="74" r="22" fill="#fff6dc" opacity=".95"/><circle cx="71" cy="68" r="20" fill="#2a4274"/>
  <path d="M0 214 Q120 186 250 206 Q380 226 600 196 V260 H0Z" fill="#dfe6f3"/>
  <g transform="translate(18 34) scale(.74)">${houseSVG()}</g>
  <path d="M0 236 Q150 214 300 232 Q450 248 600 226 V260 H0Z" fill="#f6f3ee"/>
  ${character}
  ${bubble(ICON[icon])}
  ${flakes}
  ${garland}
</svg>`;
}
const santa = (view) => `<g transform="translate(372 46) scale(1.02)">${santaSVG(view)
  .replace('<svg class="santa"', '<svg width="140" height="200"')}</g>`;
const elf = (i) => `<g transform="translate(384 62)">${elfSVG(i).replace('<svg class="elf"', '<svg width="120" height="170"')}</g>`;

const pages = { santa: banner(santa(), 'gift'), secret: banner(santa(), 'secret') };
for (let i = 0; i < 8; i++) pages[`elf-${i}`] = banner(elf(i), 'letter');

const tmp = join(tmpdir(), `mail-art-${process.pid}`);
mkdirSync(tmp, { recursive: true });
mkdirSync(new URL('../docs/mail/', import.meta.url), { recursive: true });
const css = `html,body{margin:0;background:#0f1a33}svg{display:block}.win{fill:#ffcf6b}.rays{opacity:0}.doorlight{opacity:.35}.smoke circle{opacity:.6}`;
for (const [name, svg] of Object.entries(pages)) {
  const html = join(tmp, `${name}.html`);
  writeFileSync(html, `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Mountains+of+Christmas:wght@700&display=block"><style>${css}</style>${svg}`);
  const out = new URL(`../docs/mail/${name}.png`, import.meta.url).pathname;
  execFileSync(CHROME, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=2',
    '--window-size=600,260', '--virtual-time-budget=4000', `--screenshot=${out}`, `file://${html}`], { stdio: 'ignore' });
  console.log('ok', name);
}
rmSync(tmp, { recursive: true, force: true });
