// MS — webhook da Kapso (WhatsApp).
//
// POST /api/kapso-webhook?clinicId=<ID>
// A Kapso chama este endereço a cada mensagem recebida no número da
// clínica. O webhook é registrado automaticamente pela ação
// vínculo feito pela dona (bindClinicWhatsApp em api/actions.js), com
// um segredo por clínica gerado e guardado pela MS. A resposta sai com
// a chave única da conta Kapso da Maria + o phone_number_id da clínica.
//
// Segurança: a assinatura X-Webhook-Signature é HMAC-SHA256 (hex, sem
// prefixo) do corpo bruto, com o segredo da clínica. Assinatura inválida
// → 401. Só o evento whatsapp.message.received é processado; os outros
// recebem 200 sem processar. Deduplicação por X-Idempotency-Key e
// message.id. Token e segredo nunca aparecem em log.

const crypto = require("node:crypto");
const { _ms } = require("./actions.js");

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

function validSignature(rawBody, secret, headerValue) {
  if (!secret || !headerValue) return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  const given = String(headerValue).trim().toLowerCase().replace(/^sha256=/, "");
  if (given.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

function extractText(message) {
  if (!message || typeof message !== "object") return "";
  const kapso = message.kapso && typeof message.kapso === "object" ? message.kapso : {};
  if (typeof kapso.transcript === "string" && kapso.transcript.trim()) {
    return kapso.transcript.trim();
  }
  if (message.text && typeof message.text.body === "string" && message.text.body.trim()) {
    return message.text.body.trim();
  }
  if (typeof kapso.content === "string" && kapso.content.trim()) {
    return kapso.content.trim();
  }
  return "";
}

async function processItem(db, clinic, item, idempotencyKey) {
  const message = item && typeof item === "object" ? item.message : null;
  const conversation = item && typeof item === "object" ? item.conversation : null;
  if (!message || typeof message !== "object") {
    console.error("[MS Kapso] webhook sem message, clínica", clinic.id);
    return;
  }
  const kapsoMeta = message.kapso && typeof message.kapso === "object" ? message.kapso : {};
  if (kapsoMeta.direction === "outbound" || kapsoMeta.passive === true) {
    console.error("[MS Kapso] mensagem não-inbound ignorada, clínica", clinic.id);
    return;
  }
  const payloadPhoneNumberId = String(
    item.phone_number_id || (conversation && conversation.phone_number_id) || "",
  ).trim();
  if (!payloadPhoneNumberId || (clinic.kapsoPhoneNumberId && payloadPhoneNumberId !== clinic.kapsoPhoneNumberId)) {
    console.error(
      "[MS Kapso] phone_number_id não confere, clínica", clinic.id,
      "payload:", payloadPhoneNumberId || "(ausente)",
    );
    return;
  }
  const messageId = String(message.id || "").trim();
  if (!Array.isArray(clinic.kapsoProcessedIds)) clinic.kapsoProcessedIds = [];
  const dedupeKeys = [idempotencyKey, messageId].filter(Boolean);
  if (dedupeKeys.some((k) => clinic.kapsoProcessedIds.includes(k))) {
    console.error("[MS Kapso] entrega duplicada ignorada, clínica", clinic.id, "message", messageId || "-");
    return;
  }
  const from = String(message.from || (conversation && conversation.phone_number) || "").trim();
  const bsuid = String(
    (conversation && (conversation.business_scoped_user_id || conversation.parent_business_scoped_user_id)) || "",
  ).trim();
  const contactKey = String((conversation && conversation.id) || from || bsuid || "desconhecido");
  if (!clinic.whatsappConversations || typeof clinic.whatsappConversations !== "object") {
    clinic.whatsappConversations = {};
  }
  const conv = clinic.whatsappConversations[contactKey] || { history: [], updatedAt: 0 };
  const history = Array.isArray(conv.history) ? conv.history : [];

  // Teste grátis encerrado sem assinatura: a agente pausa e não responde
  // (o paciente não recebe aviso de cobrança; a clínica vê o aviso no painel).
  if (_ms.trialExpired && _ms.trialExpired(clinic)) {
    console.error("[MS Kapso] teste grátis encerrado, agente pausada, clínica", clinic.id);
    return;
  }

  const text = extractText(message);
  // Captação: resposta atualiza o status do contato; pedido para parar
  // encerra na hora (nunca chama de novo) com uma confirmação curta.
  const captacao = text && _ms.captacaoOnReply
    ? _ms.captacaoOnReply(db, clinic, from, text)
    : null;
  let reply;
  if (captacao && captacao.optOut) {
    reply = `Entendido! Você não receberá mais mensagens da ${clinic.name}. Obrigada pelo retorno.`;
  } else if (text) {
    reply = await _ms.agentReply(db, clinic, text.slice(0, 1000), history);
  } else if (message.type === "audio") {
    reply = `Oi! Aqui é ${clinic.attendantName || "Maria"}, da ${clinic.name}. Recebi seu áudio, mas não consegui ouvir agora. Pode me escrever, por favor?`;
  } else {
    reply = `Oi! Aqui é ${clinic.attendantName || "Maria"}, da ${clinic.name}. Recebi sua mensagem. Pode me escrever o que você precisa? Posso ajudar com horários, preços ou agendamento.`;
  }

  const sendResult = await _ms.sendKapsoText({
    token: _ms.kapsoTokenForClinic(db, clinic),
    phoneNumberId: clinic.kapsoPhoneNumberId || payloadPhoneNumberId,
    to: from ? _ms.digitsOnly(from) : "",
    recipient: from ? "" : bsuid,
    text: reply,
  });
  console.error(
    "[MS Kapso] clínica", clinic.id,
    "message", messageId || "-",
    "texto", text ? `${text.length} chars` : "(sem texto)",
    "envio", sendResult.ok ? "ok" : `falhou status ${sendResult.status}`,
  );

  for (const k of dedupeKeys) clinic.kapsoProcessedIds.push(k);
  clinic.kapsoProcessedIds = clinic.kapsoProcessedIds.slice(-200);
  history.push({ role: "patient", text: text || `[${message.type || "mensagem"}]`, at: Date.now() });
  history.push({ role: "attendant", text: reply, at: Date.now(), delivered: sendResult.ok });
  conv.history = history.slice(-20);
  conv.updatedAt = Date.now();
  clinic.whatsappConversations[contactKey] = conv;
  const keys = Object.keys(clinic.whatsappConversations);
  if (keys.length > 50) {
    keys
      .sort((a, b) => (clinic.whatsappConversations[a].updatedAt || 0) - (clinic.whatsappConversations[b].updatedAt || 0))
      .slice(0, keys.length - 50)
      .forEach((k) => delete clinic.whatsappConversations[k]);
  }
}

async function handleKapsoWebhook(req, res) {
  try {
    if (req.method !== "POST") {
      res.status(405).json({ error: "Método não permitido. Use POST." });
      return;
    }
    const url = new URL(req.url || "", "https://ms-maria-wislandia.vercel.app");
    const clinicId = Number(url.searchParams.get("clinicId"));
    if (!Number.isInteger(clinicId) || clinicId <= 0) {
      res.status(400).json({ error: "clinicId inválido." });
      return;
    }
    const rawBody = await readRawBody(req);
    const db = await _ms.readDb();
    const clinic = db.clinics.find((c) => c.id === clinicId);
    if (!clinic) {
      res.status(404).json({ error: "Clínica não encontrada." });
      return;
    }
    const signature = req.headers["x-webhook-signature"];
    if (!validSignature(rawBody, clinic.kapsoWebhookSecret || "", signature)) {
      console.error("[MS Kapso] assinatura inválida, clínica", clinicId);
      res.status(401).json({ error: "Assinatura inválida." });
      return;
    }
    const event = String(req.headers["x-webhook-event"] || "").trim();
    if (event !== "whatsapp.message.received") {
      res.status(200).json({ ok: true, ignored: event || "sem-evento" });
      return;
    }
    let payload = null;
    try {
      payload = JSON.parse(rawBody.toString("utf8"));
    } catch {
      console.error("[MS Kapso] corpo inválido, clínica", clinicId);
      res.status(400).json({ error: "Corpo inválido." });
      return;
    }
    const items =
      payload && payload.batch === true && Array.isArray(payload.data) ? payload.data : [payload];
    const idempotencyKey = String(req.headers["x-idempotency-key"] || "").trim();
    await _ms.withDb(async (wdb) => {
      const wclinic = wdb.clinics.find((c) => c.id === clinicId);
      if (!wclinic) return { ok: true };
      for (const item of items) {
        await processItem(wdb, wclinic, item, items.length === 1 ? idempotencyKey : "");
      }
      return { ok: true };
    });
    res.status(200).json({ ok: true });
  } catch (e) {
    console.error("[MS Kapso] webhook exceção:", e && e.message ? e.message : String(e));
    if (!res.headersSent) {
      res.status(500).json({ error: "Erro interno." });
    }
  }
}

module.exports = handleKapsoWebhook;
module.exports.default = handleKapsoWebhook;
// Corpo bruto para validar a assinatura HMAC sobre os bytes exatos.
module.exports.config = { api: { bodyParser: false } };
