// MS — webhook da Stripe (cobrança das clínicas).
//
// POST /api/stripe-webhook
// A Stripe chama este endereço a cada evento de assinatura/pagamento. O
// endpoint é registrado automaticamente quando a dona salva a chave
// secreta no painel (setPlatformStripeKey em api/actions.js), e o
// segredo do webhook (whsec_...) fica guardado só no backend.
//
// Segurança: a assinatura do header Stripe-Signature é HMAC-SHA256 de
// "<timestamp>.<corpo bruto>" com o segredo guardado, tolerância de 5
// minutos. Assinatura inválida → 400. Idempotência por event.id (ids
// processados ficam guardados; entrega repetida recebe 200 sem
// reaplicar). Segredo e dados de cartão nunca aparecem em log.

const crypto = require("node:crypto");
const { _ms } = require("./actions.js");

const TOLERANCE_SECONDS = 5 * 60;

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 1024 * 1024) {
        reject(new Error("corpo muito grande"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

// Header: "t=<timestamp>,v1=<assinatura>[,v1=<outra>][,v0=...]".
// Válido se alguma v1 confere com HMAC-SHA256("<t>.<corpo bruto>") e o
// timestamp está dentro da tolerância.
function validStripeSignature(rawBody, secret, headerValue, nowSeconds) {
  if (!secret || !headerValue) return false;
  let timestamp = "";
  const signatures = [];
  for (const part of String(headerValue).split(",")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k === "t") timestamp = v;
    else if (k === "v1") signatures.push(v);
  }
  const ts = Number(timestamp);
  if (!timestamp || !Number.isFinite(ts) || signatures.length === 0) {
    return false;
  }
  const now = nowSeconds || Math.floor(Date.now() / 1000);
  if (Math.abs(now - ts) > TOLERANCE_SECONDS) return false;
  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.`)
    .update(rawBody)
    .digest("hex");
  return signatures.some((given) => {
    const g = given.toLowerCase();
    return (
      g.length === expected.length &&
      crypto.timingSafeEqual(Buffer.from(g), Buffer.from(expected))
    );
  });
}

async function handleStripeWebhook(req, res) {
  try {
    if (req.method !== "POST") {
      res.status(405).json({ error: "Método não permitido. Use POST." });
      return;
    }
    const rawBody = await readRawBody(req);
    const db = await _ms.readDb();
    const secret = db.settings.stripeWebhookSecret || "";
    if (!secret) {
      // Cobrança ainda não ativada: sem segredo guardado não há como
      // confiar no evento. 400 para a Stripe registrar a falha.
      console.error("[MS Stripe] webhook recebido sem cobrança ativada");
      res.status(400).json({ error: "Cobrança ainda não ativada." });
      return;
    }
    const signature = req.headers["stripe-signature"];
    if (!validStripeSignature(rawBody, secret, signature)) {
      console.error("[MS Stripe] assinatura inválida no webhook");
      res.status(400).json({ error: "Assinatura inválida." });
      return;
    }
    let event = null;
    try {
      event = JSON.parse(rawBody.toString("utf8"));
    } catch {
      console.error("[MS Stripe] corpo inválido no webhook");
      res.status(400).json({ error: "Corpo inválido." });
      return;
    }
    const eventId = String((event && event.id) || "").trim();
    const result = await _ms.withDb(async (wdb) => {
      if (!Array.isArray(wdb.settings.stripeProcessedEventIds)) {
        wdb.settings.stripeProcessedEventIds = [];
      }
      if (eventId && wdb.settings.stripeProcessedEventIds.includes(eventId)) {
        console.error("[MS Stripe] entrega duplicada ignorada:", eventId);
        return { duplicate: true };
      }
      const applied = _ms.applyStripeEvent(wdb, event);
      if (eventId) {
        wdb.settings.stripeProcessedEventIds.push(eventId);
        wdb.settings.stripeProcessedEventIds =
          wdb.settings.stripeProcessedEventIds.slice(-500);
      }
      return applied;
    });
    res.status(200).json({ received: true, ...result });
  } catch (e) {
    console.error(
      "[MS Stripe] webhook exceção:",
      e && e.message ? e.message : String(e),
    );
    if (!res.headersSent) {
      res.status(500).json({ error: "Erro interno." });
    }
  }
}

module.exports = handleStripeWebhook;
module.exports.default = handleStripeWebhook;
// Corpo bruto para validar a assinatura HMAC sobre os bytes exatos.
module.exports.config = { api: { bodyParser: false } };
// Exportado para o teste local com Stripe simulada.
module.exports._validStripeSignature = validStripeSignature;
