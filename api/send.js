// NB-bildeapp – tar imot bilder fra appen og sender dem som e-post via Resend.
// Nøkkelen ligger i Vercel som miljøvariabelen RESEND_API_KEY (aldri i koden).

const TO = "randi@norskbrannvern.no";
const FROM = "NB-bildeapp <onboarding@resend.dev>";
const MAX_IMAGES = 10;            // per forsendelse
const MAX_IMAGE_BYTES = 3_000_000; // per bilde, etter nedskalering i appen
const MAX_TOTAL_BYTES = 3_250_000; // Vercel tar imot maks 4,5 MB per forespørsel

const clean = (v, max, multi) => String(v == null ? "" : v).replace(multi ? /[\u0000-\u0009\u000b-\u001f]/g : /[\u0000-\u001f]/g, " ").trim().slice(0, max);
const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const slug = (s) => s.toLowerCase().normalize("NFKD").replace(/[æ]/g, "ae").replace(/[ø]/g, "o").replace(/[å]/g, "a")
  .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "ukjent";

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: "Kun POST" });

  // Bare godta forespørsler fra appens egen adresse
  const origin = req.headers.origin || "";
  const host = req.headers.host || "";
  if (origin && !origin.endsWith("//" + host)) return res.status(403).json({ ok: false, error: "Ikke tillatt" });

  const key = process.env.RESEND_API_KEY;
  if (!key) return res.status(500).json({ ok: false, error: "Mangler RESEND_API_KEY i Vercel" });

  let b = req.body;
  if (typeof b === "string") { try { b = JSON.parse(b); } catch { b = null; } }
  if (!b || typeof b !== "object") return res.status(400).json({ ok: false, error: "Ugyldig innsending" });

  const name = clean(b.name, 80);
  const place = clean(b.place, 160);
  const desc = clean(b.desc, 1500, true);
  const cats = (Array.isArray(b.cats) ? b.cats : []).map((c) => clean(c, 40)).filter(Boolean).slice(0, 10);
  const part = Math.max(1, Math.min(20, parseInt(b.part, 10) || 1));
  const parts = Math.max(part, Math.min(20, parseInt(b.parts, 10) || 1));
  const total = Math.max(1, Math.min(MAX_IMAGES, parseInt(b.total, 10) || 1));
  const consent = b.consent === true;
  const images = Array.isArray(b.images) ? b.images : [];

  if (!name || !place || !cats.length || !consent) return res.status(400).json({ ok: false, error: "Mangler info" });
  if (!images.length || images.length > MAX_IMAGES) return res.status(400).json({ ok: false, error: "Feil antall bilder" });

  // Sjekk at alt faktisk er JPEG-bilder og ikke for store
  let sum = 0;
  const attachments = [];
  const date = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Oslo" });
  for (let i = 0; i < images.length; i++) {
    const data = String(images[i] && images[i].data || "");
    let buf;
    try { buf = Buffer.from(data, "base64"); } catch { buf = null; }
    if (!buf || buf.length < 100 || buf.length > MAX_IMAGE_BYTES || buf[0] !== 0xff || buf[1] !== 0xd8)
      return res.status(400).json({ ok: false, error: "Ugyldig bilde" });
    sum += buf.length;
    const nr = clean(images[i].nr, 3) || String(i + 1);
    attachments.push({ filename: `${date}_${slug(name)}_${nr.padStart(2, "0")}.jpg`, content: data });
  }
  if (sum > MAX_TOTAL_BYTES) return res.status(413).json({ ok: false, error: "For store bilder" });

  const when = new Date().toLocaleString("nb-NO", { timeZone: "Europe/Oslo", dateStyle: "long", timeStyle: "short" });
  const delTxt = parts > 1 ? ` (del ${part} av ${parts})` : "";
  const subject = `Bilder fra oppdrag – ${name} – ${place}`;

  const rows = [
    ["Navn", name],
    ["Sted", place],
    ["Oppdrag", cats.join(", ")],
    ["Beskrivelse", desc || "–"],
    ["Bilder", `${total} totalt${parts > 1 ? `, ${attachments.length} i denne e-posten (del ${part} av ${parts})` : ""}`],
    ["Markedsføring", "Bekreftet: bildene kan brukes i markedsføring (sjekket med kunde dersom aktuelt)"],
    ["Sendt", when],
  ];
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;color:#151518;max-width:560px">
<div style="background:#ED1C24;color:#fff;padding:14px 18px;font-weight:bold;font-size:18px">Bilder fra oppdrag${esc(delTxt)}</div>
<table style="border-collapse:collapse;width:100%;font-size:15px">${rows.map(([k, v]) =>
  `<tr><td style="padding:8px 12px 8px 0;color:#00205B;font-weight:bold;vertical-align:top;white-space:nowrap;border-bottom:1px solid #E4E4E8">${esc(k)}</td><td style="padding:8px 0;border-bottom:1px solid #E4E4E8;white-space:pre-wrap">${esc(v)}</td></tr>`).join("")}</table>
<p style="font-size:12px;color:#77777d">Sendt fra NB-bildeapp. Bildene ligger som vedlegg.</p></div>`;
  const text = rows.map(([k, v]) => `${k}: ${v}`).join("\n");

  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: FROM, to: [TO], subject, html, text, attachments }),
    });
    if (!r.ok) {
      const detail = await r.text();
      console.error("Resend-feil", r.status, detail);
      return res.status(502).json({ ok: false, error: "Kunne ikke sende e-post" });
    }
    return res.status(200).json({ ok: true });
  } catch (e) {
    console.error("Nettverksfeil mot Resend", e);
    return res.status(502).json({ ok: false, error: "Kunne ikke sende e-post" });
  }
};
