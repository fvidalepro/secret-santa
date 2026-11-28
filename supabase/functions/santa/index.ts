/**
 * Secret Santa des lutins — the only door to the `santa` schema.
 *
 * Actions (POST JSON { action, ... }):
 *  - create  { code, name, budget, date, participants:[{name,email}], rules:[[giver,receiver]] }
 *            organizer only (SANTA_ORGANIZER_CODE). Draws on the server, so nobody sees the pairs,
 *            then e-mails each participant their personal link.
 *  - status  { admin }            organizer view: who got the e-mail, who opened it.
 *  - resend  { admin, idx }       e-mail one participant their link again.
 *  - me      { token }            a participant's mission + both conversations.
 *  - send    { token, to: "receiver" | "santa", body }   post a message; the other side gets an e-mail.
 *  - revealed { token }          the participant finished the game: e-mail them a recap of their mission, once.
 *
 * Mail goes through Brevo SMTP on port 465 (Supabase blocks 25 and 587 for Edge Functions),
 * as in the Juste Part project. Addresses and message bodies are never logged.
 */
import postgres from 'npm:postgres@3.4.5';
import nodemailer from 'npm:nodemailer@6.9.16';

const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, { prepare: false, max: 3 });
const SITE = Deno.env.get('SANTA_SITE_URL') ?? 'https://fvidalepro.github.io/secret-santa/';
const SENDER_NAME = 'Père Noël Vidale';
const ALPH = 'abcdefghijkmnpqrstuvwxyz23456789';
const MAIL_GAP_MIN = 10; // at most one "new message" e-mail per conversation every 10 minutes

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

class Oops extends Error {
  constructor(public status: number, message: string) { super(message); }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json(405, { error: 'Méthode non autorisée.' });
  try {
    const b = await req.json().catch(() => { throw new Oops(400, 'Requête illisible.'); });
    switch (b.action) {
      case 'create': return json(200, await create(b));
      case 'status': return json(200, await status(b));
      case 'resend': return json(200, await resend(b));
      case 'me': return json(200, await me(b));
      case 'send': return json(200, await send(b));
      case 'revealed': return json(200, await revealed(b));
      default: throw new Oops(400, 'Action inconnue.');
    }
  } catch (e) {
    if (e instanceof Oops) return json(e.status, { error: e.message });
    console.error('santa: unexpected', e instanceof Error ? `${e.name}: ${e.message}` : 'unknown');
    return json(500, { error: "L'atelier a un souci. Réessaie dans un instant." });
  }
});

/* ---------------- helpers ---------------- */

function token(len = 26) {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return Array.from(bytes, (x) => ALPH[x & 31]).join('');
}
function randInt(max: number) {
  const buf = new Uint32Array(1), limit = Math.floor(0x100000000 / max) * max;
  do crypto.getRandomValues(buf); while (buf[0] >= limit);
  return buf[0] % max;
}
function sameSecret(a: string, b: string) {
  if (typeof a !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
const clean = (v: unknown, max: number) => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** Every assignment respecting the rules; prefer those without mutual swaps. Exhaustive up to 9 people. */
export function draw(n: number, rules: [number, number][]) {
  const banned = new Set(rules.map(([g, r]) => `${g}>${r}`));
  const ok = (g: number, r: number) => g !== r && !banned.has(`${g}>${r}`);
  if (n <= 9) {
    const all: number[][] = [], perm: number[] = [], used = Array(n).fill(false);
    const rec = (i: number) => {
      if (i === n) { all.push(perm.slice()); return; }
      for (let r = 0; r < n; r++) if (!used[r] && ok(i, r)) { used[r] = true; perm[i] = r; rec(i + 1); used[r] = false; }
    };
    rec(0);
    const noSwap = all.filter((p) => p.every((r, g) => p[r] !== g));
    const pool = noSwap.length ? noSwap : all;
    return pool.length ? { perm: pool[randInt(pool.length)], combos: pool.length } : null;
  }
  for (let t = 0; t < 200000; t++) {
    const p = [...Array(n).keys()];
    for (let i = n - 1; i > 0; i--) { const j = randInt(i + 1); [p[i], p[j]] = [p[j], p[i]]; }
    if (p.every((r, g) => ok(g, r) && p[r] !== g)) return { perm: p, combos: 0 };
  }
  return null;
}

/* ---------------- e-mail ---------------- */

let transport: ReturnType<typeof nodemailer.createTransport> | null = null;
type Quick = { label: string; url: string };
type Letter = {
  art: string;                 // banner in docs/mail/: santa, secret, elf-0 … elf-7
  eyebrow: string;
  name: string;                // "Bonjour <name> !"
  paragraphs: string[];
  button: { label: string; url: string };
  quote?: { from: string; body: string };
  mission?: { to: string; details: string[] };  // recap card: « Tu es le Père Noël secret de <to> »
  quick?: Quick[];
  quickTitle?: string;
};
const SITE_ROOT = SITE.endsWith('/') ? SITE : `${SITE}/`;
const LIGHTS = ['#c8323c', '#ffcf6b', '#1f7a52', '#6fa8ff'];
const CHIPS = ['#1f7a52', '#c8323c', '#2f5fa8', '#8a3fa0', '#d9692f'];
const DISPLAY = "'Mountains of Christmas',Georgia,'Times New Roman',serif";

async function mail(to: string, subject: string, l: Letter) {
  transport ??= nodemailer.createTransport({
    host: 'smtp-relay.brevo.com', port: 465, secure: true,
    auth: { user: Deno.env.get('BREVO_SMTP_LOGIN')!, pass: Deno.env.get('BREVO_SMTP_KEY')! },
  });
  const quick = l.quick ?? [];
  const stripe = Array.from({ length: 24 }, (_, i) => `<td height="6" style="height:6px;line-height:6px;font-size:0;background:${LIGHTS[i % 4]}">&nbsp;</td>`).join('');
  const html = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark light"><meta name="supported-color-schemes" content="dark light">
<link href="https://fonts.googleapis.com/css2?family=Mountains+of+Christmas:wght@700&display=swap" rel="stylesheet"></head>
<body style="margin:0;padding:0;background:#0f1a33;font-family:Nunito,'Avenir Next','Helvetica Neue',Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#0f1a33" style="background:#0f1a33;padding:20px 10px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#182647" style="max-width:600px;background:#182647;border-radius:20px;overflow:hidden">
<tr><td style="padding:0;line-height:0"><img src="${SITE_ROOT}mail/${l.art}.png" width="600" alt="La maison du Père Noël Vidale sous la neige" style="display:block;width:100%;max-width:600px;height:auto;border:0;background:#253862;color:#ffcf6b;font-size:14px"></td></tr>
<tr><td style="padding:0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>${stripe}</tr></table></td></tr>
<tr><td style="padding:26px 26px 4px;color:#f6f3ee">
<p style="margin:0 0 6px;font-size:12px;font-weight:800;letter-spacing:2px;text-transform:uppercase;color:#ffcf6b">${esc(l.eyebrow)}</p>
<h1 style="margin:0 0 16px;font-family:${DISPLAY};font-size:34px;line-height:1.1;font-weight:700;color:#f6f3ee">Bonjour <span style="color:#ffcf6b">${esc(l.name)}</span> !</h1>
${l.paragraphs.map((p) => `<p style="margin:0 0 14px;font-size:16px;line-height:1.55;color:#dfe5f1">${esc(p)}</p>`).join('')}
${l.quote ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 18px"><tr>
<td width="6" bgcolor="#c8323c" style="width:6px;background:#c8323c;border-radius:12px 0 0 12px">&nbsp;</td>
<td bgcolor="#f3e6c4" style="background:#f3e6c4;border-radius:0 12px 12px 0;padding:14px 18px">
<p style="margin:0 0 6px;font-size:12px;font-weight:800;letter-spacing:1.5px;text-transform:uppercase;color:#c8323c">${esc(l.quote.from)} a écrit</p>
<p style="margin:0;font-family:Georgia,'Times New Roman',serif;font-size:18px;line-height:1.5;color:#3b2414;white-space:pre-wrap">« ${esc(l.quote.body)} »</p>
</td></tr></table>` : ''}
${l.mission ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 18px"><tr>
<td bgcolor="#f3e6c4" align="center" style="background:#f3e6c4;border-radius:14px;border:3px solid #ffcf6b;padding:18px 18px 16px">
<p style="margin:0 0 6px;font-size:12px;font-weight:800;letter-spacing:1.5px;text-transform:uppercase;color:#8f1f28">Ordre de mission</p>
<p style="margin:0 0 4px;font-size:16px;color:#3b2414">Cette année, tu es le Père Noël secret de</p>
<p style="margin:0 0 10px;font-family:${DISPLAY};font-size:40px;line-height:1.1;font-weight:700;color:#c8323c">${esc(l.mission.to)}</p>
${l.mission.details.map((d) => `<p style="margin:0 0 2px;font-size:15px;color:#3b2414">${esc(d)}</p>`).join('')}
<p style="margin:10px 0 0;font-family:${DISPLAY};font-size:18px;font-weight:700;color:#6e4127">Le Père Noël Vidale</p>
</td></tr></table>` : ''}
${quick.length ? `<p style="margin:6px 0 10px;font-size:12px;font-weight:800;letter-spacing:2px;text-transform:uppercase;color:#ffcf6b">${esc(l.quickTitle ?? 'Réponse rapide, en un clic')}</p>
<p style="margin:0 0 4px;line-height:2.7">${quick.map((q, i) => `<a href="${esc(q.url)}" style="display:inline-block;margin:0 6px 8px 0;padding:9px 15px;background:${CHIPS[i % CHIPS.length]};border-radius:999px;color:#f6f3ee;text-decoration:none;font-size:14px;font-weight:700;line-height:1.2">${esc(q.label)}</a>`).join('')}</p>` : ''}
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:18px 0 24px"><tr><td bgcolor="#c8323c" style="background:#c8323c;border-radius:999px;border-bottom:4px solid #8f1f28">
<a href="${esc(l.button.url)}" style="display:inline-block;padding:15px 26px;color:#f6f3ee;text-decoration:none;font-weight:800;font-size:17px">${esc(l.button.label)}&nbsp;→</a></td></tr></table>
</td></tr>
<tr><td bgcolor="#0f1a33" style="background:#0f1a33;padding:16px 26px 20px;border-top:2px dashed #253862">
<p style="margin:0 0 6px;font-family:${DISPLAY};font-size:19px;font-weight:700;color:#ffcf6b">Atelier du Père Noël Vidale</p>
<p style="margin:0;font-size:13px;line-height:1.5;color:#aebbd6">Ce lien est personnel : ne le transfère à personne, il dévoilerait ta mission.</p>
</td></tr></table></td></tr></table></body></html>`;
  const text = [`Bonjour ${l.name} !`, '', ...l.paragraphs, ...(l.quote ? ['', `${l.quote.from} a écrit : « ${l.quote.body} »`] : []),
    ...(l.mission ? ['', `Cette année, tu es le Père Noël secret de ${l.mission.to}.`, ...l.mission.details] : []), '',
    `${l.button.label} : ${l.button.url}`,
    ...(quick.length ? ['', 'Réponse rapide :', ...quick.map((q) => `- ${q.label} : ${q.url}`)] : []),
    '', 'Ce lien est personnel : ne le transfère à personne.'].join('\n');
  await transport.sendMail({ from: { name: SENDER_NAME, address: Deno.env.get('SMTP_SENDER_EMAIL')! }, to, subject, html, text });
}

const link = (tok: string) => `${SITE}#santa-${tok}`;
/** Opens the recipient's page on the right conversation, with an optional ready-made reply to send in one tap. */
const replyLink = (tok: string, to: 'receiver' | 'santa', msg = '') =>
  `${SITE}?to=${to}${msg ? `&msg=${encodeURIComponent(msg)}` : ''}#santa-${tok}`;
const QUICK_TO_SANTA = ['Un bon livre me ferait plaisir.', 'J’adore la déco pour la maison.', 'Une gourmandise, toujours !', 'Une sortie ou une expérience à vivre.', 'Surprends-moi !'];
const QUICK_FIRST = ['Qu’est-ce qui te ferait plaisir cette année ?', 'Plutôt livre, déco, gourmandise ou sortie ?', 'Tu as une taille ou une couleur préférée ?', 'Il y a quelque chose que tu ne veux surtout pas ?'];
const QUICK_TO_RECEIVER = ['Merci, c’est noté !', 'Tu as une couleur préférée ?', 'Tu as une taille à me donner ?', 'Autre chose qui te ferait plaisir ?'];

async function sendInvite(p: { id: string; name: string; email: string; token: string }, ev: { name: string; budget: string; exchange_date: string }) {
  const info = [ev.budget && `Budget : ${ev.budget}.`, ev.exchange_date && `Échange des cadeaux : ${ev.exchange_date}.`].filter(Boolean).join(' ');
  await mail(p.email, 'Le Père Noël Vidale t’a confié une mission secrète', {
    art: 'santa', eyebrow: 'Mission secrète', name: p.name,
    paragraphs: [
      `Le tirage au sort de « ${ev.name} » a eu lieu. Le Père Noël Vidale t’attend dans son atelier pour te révéler de qui tu seras le Père Noël secret.`,
      ...(info ? [info] : []),
      'Sur ta page, tu pourras écrire anonymement à cette personne pour lui demander ce qui lui ferait plaisir, et parler avec ton propre Père Noël secret.',
    ],
    button: { label: 'Découvrir ma mission', url: link(p.token) },
  });
  await sql`update santa.participants set invite_sent_at = now(), invite_count = invite_count + 1 where id = ${p.id}`;
}

/* ---------------- actions ---------------- */

async function create(b: any) {
  const code = Deno.env.get('SANTA_ORGANIZER_CODE');
  if (!code || !sameSecret(String(b.code ?? '').trim(), code)) throw new Oops(403, 'Code organisateur incorrect.');

  const list = Array.isArray(b.participants) ? b.participants : [];
  if (list.length < 3 || list.length > 20) throw new Oops(400, 'Il faut entre 3 et 20 participants.');
  const people = list.map((p: any) => ({ name: clean(p?.name, 24), email: clean(p?.email, 120).toLowerCase() }));
  const names = new Set<string>(), emails = new Set<string>();
  for (const p of people) {
    if (!p.name) throw new Oops(400, 'Chaque participant a besoin d’un prénom.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(p.email)) throw new Oops(400, `L’adresse mail de ${p.name} n’est pas valide.`);
    const k = p.name.toLocaleLowerCase('fr');
    if (names.has(k)) throw new Oops(400, `« ${p.name} » apparaît deux fois.`);
    if (emails.has(p.email)) throw new Oops(400, `L’adresse de ${p.name} est déjà utilisée par un autre participant.`);
    names.add(k); emails.add(p.email);
  }
  const n = people.length;
  const rules: [number, number][] = (Array.isArray(b.rules) ? b.rules : [])
    .filter((r: any) => Array.isArray(r) && Number.isInteger(r[0]) && Number.isInteger(r[1]) && r[0] >= 0 && r[1] >= 0 && r[0] < n && r[1] < n)
    .map((r: number[]) => [r[0], r[1]]);
  const result = draw(n, rules);
  if (!result) throw new Oops(400, 'Avec ces interdictions, aucun tirage n’est possible. Retire une règle et réessaie.');

  const ev = { name: clean(b.name, 60) || 'Secret Santa', budget: clean(b.budget, 30), exchange_date: clean(b.date, 40) };
  const admin = token(30);
  const rows = people.map((p, i) => ({ ...p, idx: i, elf: i % 8, token: token() }));

  const created = await sql.begin(async (tx) => {
    const [e] = await tx`insert into santa.events (name, budget, exchange_date, admin_token, combos)
      values (${ev.name}, ${ev.budget}, ${ev.exchange_date}, ${admin}, ${result.combos}) returning id`;
    const ins = await tx`insert into santa.participants ${tx(rows.map((r) => ({ event_id: e.id, idx: r.idx, name: r.name, email: r.email, elf: r.elf, token: r.token })))}
      returning id, idx`;
    const idOf = new Map(ins.map((r: any) => [r.idx, r.id]));
    for (let g = 0; g < n; g++) {
      await tx`update santa.participants set receiver_id = ${idOf.get(result.perm[g])} where id = ${idOf.get(g)}`;
    }
    return rows.map((r) => ({ ...r, id: idOf.get(r.idx) as string }));
  });

  const failed: string[] = [];
  for (const p of created) {
    try { await sendInvite(p, ev); } catch (e) {
      console.error('santa: invite failed', e instanceof Error ? e.name : 'unknown');
      failed.push(p.name);
    }
  }
  return { admin, combos: result.combos, failed };
}

async function eventByAdmin(admin: unknown) {
  const [ev] = await sql`select * from santa.events where admin_token = ${String(admin ?? '')}`;
  if (!ev) throw new Oops(404, 'Ce lien organisateur n’existe pas.');
  return ev;
}

async function status(b: any) {
  const ev = await eventByAdmin(b.admin);
  const people = await sql`select idx, name, email, elf, invite_sent_at, opened_at from santa.participants where event_id = ${ev.id} order by idx`;
  return {
    event: { name: ev.name, budget: ev.budget, date: ev.exchange_date, combos: ev.combos },
    participants: people.map((p: any) => ({ idx: p.idx, name: p.name, email: p.email, elf: p.elf, sent: !!p.invite_sent_at, opened: !!p.opened_at })),
  };
}

async function resend(b: any) {
  const ev = await eventByAdmin(b.admin);
  const [p] = await sql`select id, name, email, token, invite_count from santa.participants where event_id = ${ev.id} and idx = ${Number(b.idx)}`;
  if (!p) throw new Oops(404, 'Participant introuvable.');
  if (p.invite_count >= 6) throw new Oops(429, `Le mail de ${p.name} a déjà été envoyé plusieurs fois. Vérifie son adresse ou ses spams.`);
  try { await sendInvite(p, ev); } catch { throw new Oops(502, `Le mail de ${p.name} n’a pas pu partir. Réessaie plus tard.`); }
  return { ok: true };
}

async function participantByToken(tok: unknown) {
  const t = String(tok ?? '');
  if (!/^[a-z2-9]{20,40}$/.test(t)) throw new Oops(404, 'Ce lien est incomplet.');
  const [p] = await sql`
    select p.*, e.name as event_name, e.budget, e.exchange_date,
           r.name as receiver_name, r.elf as receiver_elf, r.email as receiver_email, r.token as receiver_token,
           s.id as santa_id, s.name as santa_name, s.email as santa_email, s.token as santa_token
    from santa.participants p
    join santa.events e on e.id = p.event_id
    join santa.participants r on r.id = p.receiver_id
    join santa.participants s on s.receiver_id = p.id
    where p.token = ${t}`;
  if (!p) throw new Oops(404, 'Ce lien ne correspond à aucune mission.');
  return p;
}

async function thread(giverId: string, meIsGiver: boolean) {
  const rows = await sql`select id, from_giver, body, created_at from santa.messages where giver_id = ${giverId} order by id`;
  return rows.map((m: any) => ({ id: Number(m.id), mine: m.from_giver === meIsGiver, body: m.body, at: m.created_at }));
}

async function me(b: any) {
  const p = await participantByToken(b.token);
  if (!p.opened_at) await sql`update santa.participants set opened_at = now() where id = ${p.id}`;
  return {
    event: { name: p.event_name, budget: p.budget, date: p.exchange_date },
    me: { name: p.name, elf: p.elf },
    receiver: { name: p.receiver_name, elf: p.receiver_elf },
    toReceiver: await thread(p.id, true),
    fromSanta: await thread(p.santa_id, false),
  };
}

async function send(b: any) {
  const p = await participantByToken(b.token);
  const body = String(b.body ?? '').trim().slice(0, 1000);
  if (!body) throw new Oops(400, 'Ton message est vide.');
  const [{ count }] = await sql`select count(*)::int as count from santa.messages m
    where m.created_at > now() - interval '1 hour'
      and ((m.giver_id = ${p.id} and m.from_giver) or (m.giver_id = ${p.santa_id} and not m.from_giver))`;
  if (count >= 40) throw new Oops(429, 'Tu as envoyé beaucoup de messages. Patiente un peu avant d’en écrire d’autres.');

  const toReceiver = b.to === 'receiver';
  const giverId = toReceiver ? p.id : p.santa_id;
  await sql`insert into santa.messages (giver_id, from_giver, body) values (${giverId}, ${toReceiver}, ${body})`;

  // E-mail the other side, at most once per conversation every MAIL_GAP_MIN minutes.
  const recipient = toReceiver
    ? { id: p.receiver_id, name: p.receiver_name, email: p.receiver_email, token: p.receiver_token }
    : { id: p.santa_id, name: p.santa_name, email: p.santa_email, token: p.santa_token };
  const kind = `msg:${giverId}`;
  const [slot] = await sql`
    insert into santa.mail_throttle (participant_id, kind, last_sent_at) values (${recipient.id}, ${kind}, now())
    on conflict (participant_id, kind) do update set last_sent_at = now()
      where santa.mail_throttle.last_sent_at < now() - make_interval(mins => ${MAIL_GAP_MIN})
    returning 1`;
  if (slot) {
    try {
      if (toReceiver) {
        await mail(recipient.email, 'Ton Père Noël secret t’a écrit', {
          art: 'secret', eyebrow: 'Message de ton Père Noël secret', name: recipient.name,
          paragraphs: ['Ton Père Noël secret, la personne qui te prépare un cadeau, t’a laissé un message. Son identité reste secrète : réponds-lui pour lui donner des idées.'],
          quote: { from: 'Ton Père Noël secret', body },
          button: { label: 'Écrire ma réponse', url: replyLink(recipient.token, 'santa') },
          quick: QUICK_TO_SANTA.map((m) => ({ label: m, url: replyLink(recipient.token, 'santa', m) })),
        });
      } else {
        await mail(recipient.email, `${p.name} t’a répondu`, {
          art: `elf-${Number(p.elf) % 8}`, eyebrow: `Message ${/^[aeiouyàâéèêëîïôûüœh]/i.test(p.name) ? 'd’' : 'de '}${p.name}`, name: recipient.name,
          paragraphs: [`${p.name}, la personne à qui tu offres un cadeau, t’a écrit. Tu es son Père Noël secret : ton identité reste cachée.`],
          quote: { from: p.name, body },
          button: { label: `Répondre à ${p.name}`, url: replyLink(recipient.token, 'receiver') },
          quick: QUICK_TO_RECEIVER.map((m) => ({ label: m, url: replyLink(recipient.token, 'receiver', m) })),
        });
      }
    } catch (e) {
      console.error('santa: message mail failed', e instanceof Error ? e.name : 'unknown');
    }
  }
  return { thread: await thread(giverId, toReceiver), emailed: !!slot };
}

async function revealed(b: any) {
  const p = await participantByToken(b.token);
  // Once per participant, whatever the number of devices or replays.
  const [slot] = await sql`insert into santa.mail_throttle (participant_id, kind, last_sent_at) values (${p.id}, 'recap', now())
    on conflict (participant_id, kind) do nothing returning 1`;
  if (!slot) return { emailed: false };
  const details = [p.budget && `Budget : ${p.budget}`, p.exchange_date && `Échange des cadeaux : ${p.exchange_date}`].filter(Boolean) as string[];
  try {
    await mail(p.email, 'Le récapitulatif de ta mission secrète', {
      art: 'santa', eyebrow: 'Récapitulatif de ta mission', name: p.name,
      paragraphs: ['Tu as découvert ta mission dans l’atelier. Pour ne pas l’oublier, la voici. Garde-la bien secrète !'],
      mission: { to: p.receiver_name, details },
      quickTitle: `Pour lancer la discussion avec ${p.receiver_name}, en un clic`,
      quick: QUICK_FIRST.map((m) => ({ label: m, url: replyLink(p.token, 'receiver', m) })),
      button: { label: `Écrire à ${p.receiver_name}`, url: replyLink(p.token, 'receiver') },
    });
  } catch (e) {
    console.error('santa: recap mail failed', e instanceof Error ? e.name : 'unknown');
    await sql`delete from santa.mail_throttle where participant_id = ${p.id} and kind = 'recap'`;
    return { emailed: false };
  }
  return { emailed: true };
}
