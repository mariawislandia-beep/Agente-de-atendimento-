// MS — backend de produção na Vercel (função serverless).
//
// Por que este arquivo existe: a interface da MS publicada na Vercel era
// só arquivos estáticos — o POST ./actions voltava 405 e NENHUM login
// funcionava naquele endereço. O servidor de ações original roda só no
// ambiente do artefato (Bun + SQLite local), que não existe na Vercel.
// Esta função é o mesmo backend, reescrito para Node sem dependências,
// falando o mesmo protocolo do cliente (@hatch/space-sdk):
//   pedido:  POST /actions  { action, args, actionCallId }
//   sucesso: HTTP 200 { data: {...} }
//   erro da ação: HTTP 400 { error: "mensagem curta em português" }
// O cliente exibe a mensagem do erro como ela vem do servidor.
//
// Banco de dados: um documento JSON guardado num Blob privado da Vercel
// (store "ms-maria-wislandia-db", BLOB_READ_WRITE_TOKEN é variável de
// ambiente do projeto — nunca aparece neste arquivo). O JSON contém todas
// as tabelas (clínicas, donos, serviços, planos, pacientes, consultas,
// faturamento, reativação e lembretes) com contadores de id. Cada pedido
// lê o documento inteiro e cada escrita regrava o documento inteiro —
// volume pequeno (poucas clínicas), operação rápida e sem custo relevante.
// Senhas: só o HASH PBKDF2 (100 mil iterações, sal por conta) fica
// gravado; a senha em texto nunca é gravada, nem aparece em log nenhum.
//
// Para testes locais: defina MS_DB_FILE=/caminho/ms-db.json e o banco
// passa a ser esse arquivo local, sem tocar no Blob de produção.

const crypto = require("node:crypto");

const BLOB_API = "https://blob.vercel-storage.com";
const DEFAULT_MONTHLY_PRICE_CENTS = 49990;
// Teste grátis para clínicas novas (decisão da Maria, 2026-12-16):
// 7 dias com acesso completo. Clínicas cadastradas antes disso não têm
// trialEndsAt e nunca expiram por esta regra.
const TRIAL_DAYS = 7;
const TRIAL_MS = TRIAL_DAYS * 24 * 60 * 60 * 1000;
function trialExpired(clinic) {
  if (!clinic || clinic.lifetime === 1) return false;
  if (clinic.status !== "trial") return false;
  if (["active", "trialing", "past_due"].includes(clinic.stripeStatus)) return false;
  return Boolean(clinic.trialEndsAt) && Date.now() > clinic.trialEndsAt;
}
function trialDaysLeft(clinic) {
  if (!clinic || !clinic.trialEndsAt || clinic.status !== "trial") return null;
  if (clinic.lifetime === 1) return null;
  return Math.max(0, Math.ceil((clinic.trialEndsAt - Date.now()) / (24 * 60 * 60 * 1000)));
}
// Planos da MS (Maria, 2026-12-16): mensal sem compromisso usa o valor
// padrão editável do painel; planos no cartão com compromisso têm valor
// mensal fixo. Qualquer plano mantém o teste grátis de 7 dias no início.
const PLAN_OPTIONS = [
  { months: 1, monthlyPriceCents: null, commitment: false },
  { months: 3, monthlyPriceCents: 47499, commitment: true },
  { months: 6, monthlyPriceCents: 44999, commitment: true },
  { months: 12, monthlyPriceCents: 42499, commitment: true },
];
function planOptions(db) {
  return PLAN_OPTIONS.map((p) => ({
    months: p.months,
    monthlyPriceCents:
      p.monthlyPriceCents ?? db.settings.monthlyPriceCents,
    commitment: p.commitment,
  }));
}
const DB_PATHNAME = "ms-db.json";

const TABLE_NAMES = [
  "clinics",
  "owners",
  "services",
  "clinicPlans",
  "patients",
  "appointments",
  "revenueEntries",
  "outreach",
  "reminders",
  "captacao",
];

function emptyDb() {
  const db = {
    version: 1,
    seq: {},
    updatedAt: Date.now(),
    // Configurações da plataforma MS (não são de uma clínica): valor
    // mensal padrão e a chave da conta Kapso da Maria. A chave fica só
    // neste documento privado do backend; nenhuma ação a devolve inteira.
    settings: {
      monthlyPriceCents: DEFAULT_MONTHLY_PRICE_CENTS,
      kapsoApiToken: "",
      kapsoTokenUpdatedAt: null,
      // Cobrança Stripe da MS: chave secreta da conta da Maria (só aqui,
      // no backend), produto/preço recorrente e webhook registrados
      // automaticamente ao salvar a chave. Tudo vazio = cobrança ainda
      // não ativada; nada é cobrado e nenhuma clínica é bloqueada.
      stripeSecretKey: "",
      stripeKeyUpdatedAt: null,
      stripeAccountId: "",
      stripeProductId: "",
      stripePriceId: "",
      stripePriceCents: null,
      stripeWebhookId: "",
      stripeWebhookSecret: "",
      stripeProcessedEventIds: [],
      // Preços Stripe dos planos com compromisso: { "3": priceId, ... }
      stripePlanPriceIds: {},
    },
  };
  for (const t of TABLE_NAMES) {
    db[t] = [];
    db.seq[t] = 1;
  }
  // Donos da MS (Maria e Samuel, 50% cada). E-mail e senha ficam VAZIOS
  // até serem definidos — a senha é definida pela própria dona (formulário
  // "Definir acesso dos donos" na página de login) ou pela ação
  // setOwnerAccess, que grava só o hash. Nenhum e-mail ou senha de dono
  // aparece neste arquivo.
  db.owners = [
    { id: 1, name: "Maria", sharePercent: 50, email: "", passwordHash: "", createdAt: Date.now() },
    { id: 2, name: "Samuel", sharePercent: 50, email: "", passwordHash: "", createdAt: Date.now() },
  ];
  db.seq.owners = 3;
  return db;
}

function cloneDb(db) {
  return JSON.parse(JSON.stringify(db));
}

function normalizeDb(raw) {
  const db = emptyDb();
  if (!raw || typeof raw !== "object") return db;
  for (const t of TABLE_NAMES) {
    if (Array.isArray(raw[t])) db[t] = raw[t];
  }
  if (raw.seq && typeof raw.seq === "object") {
    for (const t of TABLE_NAMES) {
      const n = Number(raw.seq[t]);
      if (Number.isFinite(n) && n > 0) db.seq[t] = Math.floor(n);
    }
  }
  if (raw.settings && typeof raw.settings === "object") {
    const price = Number(raw.settings.monthlyPriceCents);
    if (Number.isInteger(price) && price >= 0 && price <= 100000000) {
      db.settings.monthlyPriceCents = price;
    }
    if (typeof raw.settings.kapsoApiToken === "string") {
      db.settings.kapsoApiToken = raw.settings.kapsoApiToken.trim();
    }
    const updatedAt = Number(raw.settings.kapsoTokenUpdatedAt);
    db.settings.kapsoTokenUpdatedAt =
      Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : null;
    for (const field of [
      "stripeSecretKey",
      "stripeAccountId",
      "stripeProductId",
      "stripePriceId",
      "stripeWebhookId",
      "stripeWebhookSecret",
    ]) {
      if (typeof raw.settings[field] === "string") {
        db.settings[field] = raw.settings[field].trim();
      }
    }
    const stripeUpdatedAt = Number(raw.settings.stripeKeyUpdatedAt);
    db.settings.stripeKeyUpdatedAt =
      Number.isFinite(stripeUpdatedAt) && stripeUpdatedAt > 0
        ? stripeUpdatedAt
        : null;
    const stripePriceCents = Number(raw.settings.stripePriceCents);
    db.settings.stripePriceCents =
      Number.isInteger(stripePriceCents) && stripePriceCents >= 0
        ? stripePriceCents
        : null;
    if (Array.isArray(raw.settings.stripeProcessedEventIds)) {
      db.settings.stripeProcessedEventIds = raw.settings.stripeProcessedEventIds
        .filter((id) => typeof id === "string" && id.trim())
        .slice(-500);
    }
    if (raw.settings.stripePlanPriceIds && typeof raw.settings.stripePlanPriceIds === "object") {
      for (const m of ["3", "6", "12"]) {
        const v = raw.settings.stripePlanPriceIds[m];
        if (typeof v === "string" && v.trim()) {
          db.settings.stripePlanPriceIds[m] = v.trim();
        }
      }
    }
  }
  // Migração do modelo antigo (token por clínica) para a conta Kapso
  // única da Maria: promove o token da clínica de teste conectada (ou da
  // primeira clínica conectada) a token da plataforma, sem expor o valor
  // e sem tocar em número, webhook ou segredo já registrados. Tokens
  // antigos iguais ao promovido saem das clínicas; um token antigo
  // diferente é mantido só como reserva interna para não derrubar uma
  // conexão existente antes de a dona trocar a chave da plataforma.
  if (!db.settings.kapsoApiToken) {
    const candidates = db.clinics
      .filter(
        (c) =>
          c.whatsappStatus === "conectado" &&
          typeof c.kapsoApiToken === "string" &&
          c.kapsoApiToken.trim(),
      )
      .sort((a, b) => {
        if (a.id === 11) return -1;
        if (b.id === 11) return 1;
        return (a.whatsappConnectedAt || 0) - (b.whatsappConnectedAt || 0);
      });
    const migrated = candidates[0];
    if (migrated) {
      db.settings.kapsoApiToken = migrated.kapsoApiToken.trim();
      db.settings.kapsoTokenUpdatedAt =
        migrated.whatsappConnectedAt || Date.now();
    }
  }
  if (db.settings.kapsoApiToken) {
    for (const clinic of db.clinics) {
      if (
        typeof clinic.kapsoApiToken === "string" &&
        clinic.kapsoApiToken.trim() === db.settings.kapsoApiToken
      ) {
        clinic.kapsoApiToken = "";
      }
    }
  }
  // Garante que os dois donos existam mesmo num banco antigo.
  for (const seed of emptyDb().owners) {
    if (!db.owners.some((o) => o.name.toLowerCase() === seed.name.toLowerCase())) {
      db.owners.push({ ...seed, id: db.seq.owners++ });
    }
  }
  return db;
}

// URL do documento no Blob. Depois do primeiro PUT o Blob devolve a URL;
// ela também pode vir da variável de ambiente MS_DB_BLOB_URL.
let cachedDbUrl = process.env.MS_DB_BLOB_URL || "";

async function blobListUrl() {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  const res = await fetch(
    `${BLOB_API}/?prefix=${encodeURIComponent(DB_PATHNAME)}&limit=1`,
    { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) },
  );
  if (!res.ok) return "";
  const body = await res.json().catch(() => null);
  const first = body && Array.isArray(body.blobs) ? body.blobs[0] : null;
  return first && typeof first.url === "string" ? first.url : "";
}

async function loadDb() {
  // Testes locais: arquivo JSON.
  if (process.env.MS_DB_FILE) {
    const fs = await import("node:fs/promises");
    try {
      const text = await fs.readFile(process.env.MS_DB_FILE, "utf8");
      return normalizeDb(JSON.parse(text));
    } catch {
      return emptyDb();
    }
  }
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token) {
    throw new Error("Banco de dados da MS não configurado no servidor. Tente de novo em instantes.");
  }
  let url = cachedDbUrl;
  if (!url) url = await blobListUrl();
  if (!url) return emptyDb();
  cachedDbUrl = url;
  // Blobs privados são servidos com cache: sem ?cache=0 o download pode
  // devolver a versão anterior do documento. Sempre ler sem cache.
  const freshUrl = new URL(url);
  freshUrl.searchParams.set("cache", "0");
  const res = await fetch(freshUrl.toString(), {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(8000),
  });
  if (res.status === 404) return emptyDb();
  if (!res.ok) {
    throw new Error("Não foi possível ler o banco de dados da MS agora. Tente de novo em instantes.");
  }
  const text = await res.text();
  try {
    return normalizeDb(JSON.parse(text));
  } catch {
    throw new Error("Banco de dados da MS inválido. Fale com a equipe da MS.");
  }
}

async function saveDb(db) {
  db.updatedAt = Date.now();
  const text = JSON.stringify(db);
  if (process.env.MS_DB_FILE) {
    const fs = await import("node:fs/promises");
    await fs.writeFile(process.env.MS_DB_FILE, text, "utf8");
    return;
  }
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token) {
    throw new Error("Banco de dados da MS não configurado no servidor. Tente de novo em instantes.");
  }
  const res = await fetch(`${BLOB_API}/${DB_PATHNAME}`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "x-add-random-suffix": "0",
      "x-allow-overwrite": "1",
      "x-cache-control-max-age": "0",
      "x-vercel-blob-access": "private",
      "x-api-version": "7",
    },
    body: text,
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    throw new Error("Não foi possível gravar no banco de dados da MS agora. Tente de novo em instantes.");
  }
  const body = await res.json().catch(() => null);
  if (body && typeof body.url === "string" && body.url) cachedDbUrl = body.url;
}

// Fila por instância: evita duas escritas concorrentes na mesma instância
// lerem o mesmo documento e uma sobrescrever a outra.
let writeQueue = Promise.resolve();
function withWriteLock(fn) {
  const run = writeQueue.then(fn, fn);
  writeQueue = run.then(() => undefined, () => undefined);
  return run;
}

async function withDb(mutator) {
  return withWriteLock(async () => {
    const db = await loadDb();
    const result = await mutator(db);
    await saveDb(db);
    return result;
  });
}

async function readDb() {
  return loadDb();
}

// --- validação (mesmas mensagens do backend original) -------------------
function err(msg) {
  return new Error(msg);
}
function reqStr(v, { min = 0, max = 400, label = "campo" } = {}) {
  const s = typeof v === "string" ? v.trim() : "";
  if (s.length < min) throw err(`Informe ${label}.`);
  if (s.length > max) throw err(`${label} muito longo.`);
  return s;
}
function optStr(v, max = 400) {
  const s = typeof v === "string" ? v.trim() : "";
  if (s.length > max) throw err("Campo muito longo.");
  return s;
}
function reqInt(v, { min = 0, max = 100000000, label = "valor" } = {}) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw err(`${label} inválido.`);
  return n;
}
function reqId(v, label = "id") {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw err(`${label} inválido.`);
  return n;
}
function reqEnum(v, values, label = "opção") {
  if (!values.includes(v)) throw err(`${label} inválida.`);
  return v;
}
function reqEmail(v) {
  const s = reqStr(v, { min: 3, max: 160, label: "o e-mail" });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw err("Informe um e-mail válido.");
  return s;
}

// --- senhas: PBKDF2, mesmo formato do backend original ------------------
// "pbkdf2$<iterações>$<sal base64>$<hash base64>" — só o hash é gravado.
const PBKDF2_ITERATIONS = 100000;

function bytesToB64(bytes) {
  return Buffer.from(bytes).toString("base64");
}
function b64ToBytes(b64) {
  return new Uint8Array(Buffer.from(b64, "base64"));
}

async function hashPassword(password) {
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await globalThis.crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    key,
    256,
  );
  return `pbkdf2$${PBKDF2_ITERATIONS}$${bytesToB64(salt)}$${bytesToB64(new Uint8Array(bits))}`;
}

async function verifyPassword(password, stored) {
  const parts = String(stored || "").split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
  const iterations = Number(parts[1]);
  if (!Number.isFinite(iterations) || iterations <= 0) return false;
  const salt = b64ToBytes(parts[2] || "");
  const expected = parts[3] || "";
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await globalThis.crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    key,
    256,
  );
  const actual = bytesToB64(new Uint8Array(bits));
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

// Sessão curta das donas para as ações sensíveis da plataforma (chave
// Kapso, valor mensal e vínculo de números). O login devolve um token
// assinado com HMAC usando o hash da senha da dona como chave: trocar a
// senha invalida sessões antigas. Nenhuma senha é gravada no aparelho.
function ownerSessionSignature(owner, payload) {
  return crypto
    .createHmac("sha256", `${owner.passwordHash}|${owner.email || ""}`)
    .update(payload)
    .digest("base64url");
}
function issueOwnerSession(owner) {
  const payload = Buffer.from(
    JSON.stringify({ ownerId: owner.id, exp: Date.now() + 12 * 60 * 60 * 1000 }),
    "utf8",
  ).toString("base64url");
  return `${payload}.${ownerSessionSignature(owner, payload)}`;
}
function requireOwnerSession(db, token) {
  const fail = () =>
    err("Sua sessão de dona expirou. Saia e entre de novo para continuar.");
  const parts = String(token || "").split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) throw fail();
  let data;
  try {
    data = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
  } catch {
    throw fail();
  }
  const owner = db.owners.find((o) => o.id === Number(data.ownerId));
  if (!owner || !owner.passwordHash || !(Number(data.exp) > Date.now())) {
    throw fail();
  }
  const expected = ownerSessionSignature(owner, parts[0]);
  const given = parts[1];
  if (
    given.length !== expected.length ||
    !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected))
  ) {
    throw fail();
  }
  return owner;
}

// --- helpers de dados ----------------------------------------------------
function iso(ms) {
  return ms ? new Date(ms).toISOString() : null;
}
function brl(cents) {
  return (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}
// Hora amigável: "08:00" -> "8h", "18:30" -> "18h30".
function friendlyTime(value) {
  const m = String(value || "").match(/^(\d{1,2}):(\d{2})/);
  if (!m) return String(value || "");
  const hour = Number(m[1]);
  return m[2] === "00" ? `${hour}h` : `${hour}h${m[2]}`;
}
// Horários agrupados e curtos: dias seguidos com o mesmo horário viram
// uma faixa só ("de segunda a sexta, das 8h às 18h"), nunca dia por dia.
function formatHours(hoursJson) {
  try {
    const parsed = JSON.parse(hoursJson);
    if (!Array.isArray(parsed) || parsed.length === 0) return "Não informado.";
    const dayOrder = ["segunda", "terça", "quarta", "quinta", "sexta", "sábado", "domingo"];
    const normDay = (day) =>
      String(day || "")
        .toLowerCase()
        .replace(/-feira$/, "")
        .trim();
    const entries = parsed
      .map((h) => ({
        day: normDay(h.day),
        idx: dayOrder.indexOf(normDay(h.day)),
        closed: Boolean(h.closed) || !h.open || !h.close,
        open: h.open || "",
        close: h.close || "",
      }))
      .filter((h) => h.day);
    if (entries.length === 0) return "Não informado.";
    if (entries.every((h) => h.idx >= 0)) entries.sort((a, b) => a.idx - b.idx);
    const openGroups = [];
    const closedDays = [];
    for (const h of entries) {
      if (h.closed) {
        closedDays.push(h.day);
        continue;
      }
      const last = openGroups[openGroups.length - 1];
      if (last && last.open === h.open && last.close === h.close && h.idx === last.endIdx + 1) {
        last.endDay = h.day;
        last.endIdx = h.idx;
      } else {
        openGroups.push({ startDay: h.day, endDay: h.day, endIdx: h.idx, open: h.open, close: h.close });
      }
    }
    if (openGroups.length === 0) return "Fechado todos os dias.";
    const parts = openGroups.map((g) => {
      const days = g.startDay === g.endDay ? g.startDay : `de ${g.startDay} a ${g.endDay}`;
      return `${days}, das ${friendlyTime(g.open)} às ${friendlyTime(g.close)}`;
    });
    let text = parts.join("; ");
    if (closedDays.length > 0 && closedDays.length < 7) {
      const closedText =
        closedDays.length === 1
          ? `${closedDays[0]} fechado`
          : `${closedDays.slice(0, -1).join(", ")} e ${closedDays[closedDays.length - 1]} fechado`;
      text += ` (${closedText})`;
    }
    return text;
  } catch {
    return "Não informado.";
  }
}
function nextId(db, table) {
  const id = db.seq[table] || 1;
  db.seq[table] = id + 1;
  return id;
}
function insertRow(db, table, values) {
  const row = { id: nextId(db, table), createdAt: Date.now(), ...values };
  db[table].push(row);
  return row;
}
function findClinic(db, clinicId) {
  const clinic = db.clinics.find((c) => c.id === clinicId);
  if (!clinic) throw err("Clínica não encontrada.");
  return clinic;
}
function findInClinic(db, table, clinicId, id, notFoundMsg) {
  const row = db[table].find((r) => r.id === id && r.clinicId === clinicId);
  if (!row) throw err(notFoundMsg);
  return row;
}
function platformKapsoToken(db) {
  return db && db.settings && typeof db.settings.kapsoApiToken === "string"
    ? db.settings.kapsoApiToken.trim()
    : "";
}
function kapsoTokenForClinic(db, clinic) {
  return platformKapsoToken(db) || (clinic.kapsoApiToken || "").trim();
}
function toClinic(row, db) {
  return {
    id: row.id,
    name: row.name,
    ownerName: row.ownerName || "",
    email: row.email || "",
    phone: row.phone || "",
    specialty: row.specialty || "",
    city: row.city || "",
    websiteUrl: row.websiteUrl || "",
    status: row.status,
    trialEndsAt: iso(row.trialEndsAt),
    trialDaysLeft: trialDaysLeft(row),
    trialExpired: trialExpired(row),
    planMonths: row.planMonths ?? null,
    planMonthlyPriceCents: row.planMonthlyPriceCents ?? null,
    commitmentEndsAt: iso(row.commitmentEndsAt),
    planName: row.planName || "MS Mensal",
    monthlyPriceCents: row.monthlyPriceCents ?? DEFAULT_MONTHLY_PRICE_CENTS,
    lifetime: row.lifetime === 1,
    stripeStatus: row.stripeStatus || "a_conectar",
    stripeCustomerId: row.stripeCustomerId ?? null,
    stripeSubscriptionId: row.stripeSubscriptionId ?? null,
    // true = assinatura em modo real, false = modo teste, null = nenhuma.
    stripeLivemode:
      typeof row.stripeLivemode === "boolean" ? row.stripeLivemode : null,
    // A clínica só sabe SE a cobrança está ativada e em que modo — nunca
    // vê a chave secreta da Stripe.
    stripeConfigured: Boolean(platformStripeKey(db)),
    stripeMode: stripeModeOf(platformStripeKey(db)),
    attendantName: row.attendantName || "Maria",
    knowledge: row.knowledge || "",
    rules: row.rules || "",
    hoursJson: row.hoursJson || "[]",
    whatsappConnected:
      row.whatsappStatus === "conectado" &&
      kapsoTokenForClinic(db, row).length > 0 &&
      Boolean(row.kapsoPhoneNumberId) &&
      Boolean(row.kapsoWebhookId),
    whatsappStatus: row.whatsappStatus || "nao_conectado",
    kapsoNumberType: row.kapsoNumberType || "",
    whatsappNumber: row.whatsappNumber || "",
    // A clínica nunca recebe nem vê a chave da conta Kapso da MS.
    kapsoTokenPreview: "",
    whatsappConnectedAt: iso(row.whatsappConnectedAt),
    captacaoAtiva: row.captacaoAtiva === 1,
    captacaoLimiteDia: row.captacaoLimiteDia ?? 20,
    createdAt: iso(row.createdAt),
  };
}
function newClinicDefaults(db) {
  return {
    ownerName: "",
    email: "",
    phone: "",
    specialty: "",
    city: "",
    websiteUrl: "",
    status: "trial",
    trialEndsAt: Date.now() + TRIAL_MS,
    planName: "MS Mensal",
    monthlyPriceCents:
      db && db.settings && Number.isInteger(db.settings.monthlyPriceCents)
        ? db.settings.monthlyPriceCents
        : DEFAULT_MONTHLY_PRICE_CENTS,
    lifetime: 0,
    stripeStatus: "a_conectar",
    stripeCustomerId: null,
    stripeSubscriptionId: null,
    stripeLivemode: null,
    passwordHash: "",
    attendantName: "Maria",
    knowledge: "",
    rules: "",
    hoursJson: "[]",
    kapsoApiToken: "",
    whatsappStatus: "nao_conectado",
    whatsappNumber: "",
    whatsappConnectedAt: null,
    kapsoPhoneNumberId: "",
    kapsoNumberType: "",
    kapsoWebhookId: "",
    kapsoWebhookSecret: "",
    whatsappConversations: {},
    kapsoProcessedIds: [],
  };
}
function ensureReminders(db, clinicId) {
  const now = Date.now();
  const upcoming = db.appointments.filter((a) => a.clinicId === clinicId);
  const existing = db.reminders.filter((r) => r.clinicId === clinicId);
  const have = new Set(existing.map((r) => `${r.appointmentId}:${r.kind}`));
  for (const appt of upcoming) {
    if (appt.status === "concluido" || appt.status === "cancelado") continue;
    const start = appt.startsAt;
    if (start <= now) continue;
    for (const k of [
      { kind: "24h", due: start - 24 * 60 * 60 * 1000 },
      { kind: "1h", due: start - 60 * 60 * 1000 },
    ]) {
      if (k.due <= now && !have.has(`${appt.id}:${k.kind}`)) {
        insertRow(db, "reminders", {
          clinicId,
          appointmentId: appt.id,
          kind: k.kind,
          dueAt: k.due,
          status: "pendente",
        });
      }
    }
  }
}

// --- IA (agente de atendimento / reativação) ------------------------------
// Usa o Vercel AI Gateway quando AI_GATEWAY_API_KEY estiver configurada no
// projeto; sem ela, responde com as regras do painel (sem inventar nada).
async function aiComplete(system, user) {
  const key = process.env.AI_GATEWAY_API_KEY;
  // Diagnóstico (temporário): só sim/não, nunca o valor da chave.
  console.error("[MS AI diag] AI_GATEWAY_API_KEY presente:", Boolean(key));
  if (key) {
    try {
      const res = await fetch("https://ai-gateway.vercel.sh/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({
          model: "openai/gpt-4o-mini",
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
          response_format: { type: "json_object" },
        }),
        signal: AbortSignal.timeout(9000),
      });
      if (res.ok) {
        const body = await res.json();
        const content = body?.choices?.[0]?.message?.content || "";
        try {
          const parsed = JSON.parse(content);
          const text = parsed.reply || parsed.message || "";
          if (typeof text === "string" && text.trim()) return text.trim();
        } catch {
          if (content.trim()) return content.trim();
        }
        // Diagnóstico (temporário): gateway respondeu OK mas sem texto útil.
        console.error("[MS AI diag] AI Gateway HTTP", res.status, "sem texto utilizável na resposta");
      } else {
        // Diagnóstico (temporário): registra status e corpo do erro.
        const errBody = await res.text().catch(() => "");
        console.error(
          "[MS AI diag] AI Gateway erro HTTP",
          res.status,
          String(errBody).replace(/vck_[A-Za-z0-9_-]+/g, "[chave-redigida]").slice(0, 1000),
        );
      }
    } catch (e) {
      // Diagnóstico (temporário): registra a exceção (rede/timeout/etc.).
      console.error("[MS AI diag] AI Gateway exceção:", e && e.message ? e.message : String(e));
      // Cai para a resposta com as regras do painel, sem inventar nada.
    }
  }
  return null;
}


// --- Kapso (WhatsApp) -----------------------------------------------------
// Modelo decidido pela Maria: TODAS as clínicas conectam pela conta
// Kapso dela (projeto "Ms"), com UMA chave de plataforma guardada no
// backend. A clínica não cria conta nem cola token: a dona conecta o
// número na conta dela e vincula esse número à clínica no painel das
// donas. Ao vincular, a MS registra o webhook daquele número para
// /api/kapso-webhook?clinicId=<ID> e só marca "conectado" depois de
// chave + número + webhook confirmados. Um número só fica vinculado a
// uma clínica por vez (inclusive o sandbox de teste).
// Chave e segredo do webhook NUNCA aparecem em log nem voltam inteiros
// para o frontend.
const KAPSO_API = "https://api.kapso.ai";
const MS_PUBLIC_URL = "https://ms-maria-wislandia.vercel.app";
const KAPSO_SANDBOX_DIGITS = "56920403095";

function digitsOnly(v) {
  return String(v || "").replace(/\D/g, "");
}

function redactKapso(text, secrets) {
  let out = String(text || "");
  for (const s of secrets || []) {
    if (s) out = out.split(s).join("[redigido]");
  }
  return out.slice(0, 500);
}

async function kapsoFetch(token, path, options = {}) {
  return fetch(`${KAPSO_API}${path}`, {
    ...options,
    headers: {
      "X-API-Key": token,
      Accept: "application/json",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
    signal: AbortSignal.timeout(8000),
  });
}

function parseKapsoNumbers(body) {
  const rawList =
    body && typeof body === "object"
      ? body.data || body.phone_numbers || body.items || (Array.isArray(body) ? body : [])
      : [];
  const numbers = [];
  if (!Array.isArray(rawList)) return numbers;
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const phoneNumberId = String(
      item.phone_number_id || item.whatsapp_phone_number_id || item.id || "",
    ).trim();
    const display = typeof item.display_phone_number === "string" ? item.display_phone_number : "";
    const normalized =
      typeof item.display_phone_number_normalized === "string"
        ? digitsOnly(item.display_phone_number_normalized)
        : digitsOnly(display);
    const name = String(item.name || item.verified_name || item.display_name || "");
    const typeRaw = String(item.type || item.kind || item.number_type || item.environment || "");
    const sandbox =
      item.is_sandbox === true ||
      item.sandbox === true ||
      /sandbox/i.test(`${typeRaw} ${name}`) ||
      normalized === KAPSO_SANDBOX_DIGITS;
    if (phoneNumberId || display) {
      numbers.push({ phoneNumberId, display, normalized, sandbox });
    }
  }
  return numbers;
}

async function fetchKapsoNumbers(token) {
  let res;
  try {
    res = await kapsoFetch(token, "/platform/v1/whatsapp/phone_numbers", {
      method: "GET",
    });
  } catch {
    throw err(
      "Não foi possível falar com a Kapso agora. Confira sua conexão e tente de novo em instantes.",
    );
  }
  if (res.status === 401 || res.status === 403) {
    throw err(
      "A Kapso não reconheceu esta chave. Confira se você copiou a chave inteira criada em Integrate → API keys, no projeto Ms da sua conta, e tente de novo.",
    );
  }
  if (!res.ok) {
    throw err(
      `A Kapso não confirmou agora (resposta ${res.status}). Tente de novo em instantes.`,
    );
  }
  let body;
  try {
    body = await res.json();
  } catch {
    throw err("A Kapso respondeu de um jeito inesperado. Tente de novo em instantes.");
  }
  return parseKapsoNumbers(body);
}

function platformSettingsView(db) {
  const token = platformKapsoToken(db);
  const stripeKey = platformStripeKey(db);
  return {
    monthlyPriceCents: db.settings.monthlyPriceCents,
    kapsoConfigured: Boolean(token),
    kapsoTokenPreview: token ? `••••••••${token.slice(-4)}` : "",
    kapsoTokenUpdatedAt: iso(db.settings.kapsoTokenUpdatedAt),
    // Cobrança Stripe: só estado e últimos 4 dígitos — a chave secreta e
    // o segredo do webhook nunca voltam para o frontend.
    stripeConfigured: Boolean(stripeKey),
    stripeMode: stripeModeOf(stripeKey),
    stripeKeyPreview: stripeKey ? `••••••••${stripeKey.slice(-4)}` : "",
    stripeKeyUpdatedAt: iso(db.settings.stripeKeyUpdatedAt),
    stripePriceCents: db.settings.stripePriceCents ?? null,
    stripeWebhookConfigured: Boolean(db.settings.stripeWebhookSecret),
    stripeActiveSubscriptions: db.clinics.filter((c) =>
      STRIPE_ACTIVE_STATUSES.includes(c.stripeStatus),
    ).length,
  };
}

function newWebhookSecret() {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(32));
  return Buffer.from(bytes).toString("hex");
}

function kapsoWebhookUrl(clinicId) {
  return `${MS_PUBLIC_URL}/api/kapso-webhook?clinicId=${clinicId}`;
}

function extractWebhookId(body) {
  if (!body || typeof body !== "object") return "";
  const candidates = [
    body.id,
    body.data && body.data.id,
    body.webhook && body.webhook.id,
    body.data && body.data.webhook && body.data.webhook.id,
    body.whatsapp_webhook && body.whatsapp_webhook.id,
    body.data && body.data.whatsapp_webhook && body.data.whatsapp_webhook.id,
  ];
  for (const c of candidates) {
    if (c != null && String(c).trim()) return String(c).trim();
  }
  return "";
}

// A Kapso pode gerar o secret_key dela ao criar o webhook (kind kapso) e
// devolvê-lo na resposta. Se vier um segredo na resposta, é ele que assina
// as entregas — a MS guarda esse, não o que ela mesma gerou.
function extractWebhookSecret(body) {
  if (!body || typeof body !== "object") return "";
  const candidates = [
    body.secret_key,
    body.data && body.data.secret_key,
    body.webhook && body.webhook.secret_key,
    body.data && body.data.webhook && body.data.webhook.secret_key,
    body.whatsapp_webhook && body.whatsapp_webhook.secret_key,
    body.data && body.data.whatsapp_webhook && body.data.whatsapp_webhook.secret_key,
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim()) return c.trim();
  }
  return "";
}

// Registra (ou atualiza) o webhook desta clínica na Kapso. Devolve
// { webhookId, secret } confirmados (o secret pode ser o gerado pela
// Kapso e devolvido na resposta). Lança erro em português se a Kapso não
// confirmar. O corpo vai embrulhado em { whatsapp_webhook: {...} } — sem
// o embrulho a Kapso responde 400 missing_parameter: whatsapp_webhook.
async function registerKapsoWebhook({ token, phoneNumberId, clinicId, secret }) {
  const url = kapsoWebhookUrl(clinicId);
  const payload = {
    kind: "kapso",
    url,
    secret_key: secret,
    events: ["whatsapp.message.received"],
    active: true,
    buffer_enabled: false,
    payload_version: "v2",
  };
  const basePath = `/platform/v1/whatsapp/phone_numbers/${encodeURIComponent(phoneNumberId)}/webhooks`;
  // Se já existir um webhook nosso para esta clínica, atualiza em vez de duplicar.
  try {
    const listRes = await kapsoFetch(token, basePath, { method: "GET" });
    if (listRes.ok) {
      const listBody = await listRes.json().catch(() => null);
      const items =
        listBody && typeof listBody === "object"
          ? listBody.data || listBody.webhooks || listBody.items || []
          : [];
      if (Array.isArray(items)) {
        const ours = items.find(
          (w) => w && typeof w === "object" && typeof w.url === "string" && w.url === url,
        );
        const existingId = ours ? extractWebhookId(ours) : "";
        if (existingId) {
          for (const method of ["PATCH", "PUT"]) {
            const updRes = await kapsoFetch(
              token,
              `${basePath}/${encodeURIComponent(existingId)}`,
              { method, body: JSON.stringify({ whatsapp_webhook: payload }) },
            );
            if (updRes.ok) {
              const updBody = await updRes.json().catch(() => null);
              return { webhookId: existingId, secret: extractWebhookSecret(updBody) || secret };
            }
            if (updRes.status !== 404 && updRes.status !== 405) {
              const errText = await updRes.text().catch(() => "");
              console.error(
                "[MS Kapso] atualizar webhook falhou",
                updRes.status,
                redactKapso(errText, [token, secret]),
              );
              throw err(
                `A Kapso não confirmou a atualização do webhook (resposta ${updRes.status}). O WhatsApp continua não conectado — tente de novo em instantes.`,
              );
            }
          }
        }
      }
    }
  } catch (e) {
    if (e instanceof Error && /Kapso não confirmou/.test(e.message)) throw e;
    console.error("[MS Kapso] listar webhooks falhou:", e && e.message ? e.message : String(e));
    // Segue para a criação; se já existir, a Kapso responde e tratamos abaixo.
  }
  let res;
  try {
    res = await kapsoFetch(token, basePath, {
      method: "POST",
      body: JSON.stringify({ whatsapp_webhook: payload }),
    });
  } catch (e) {
    console.error("[MS Kapso] criar webhook exceção:", e && e.message ? e.message : String(e));
    throw err(
      "Não foi possível falar com a Kapso agora para registrar o webhook. O WhatsApp continua não conectado — tente de novo em instantes.",
    );
  }
  const bodyText = await res.text().catch(() => "");
  if (!res.ok) {
    console.error("[MS Kapso] criar webhook falhou", res.status, redactKapso(bodyText, [token, secret]));
    throw err(
      `A Kapso aceitou a chave e o número, mas não confirmou o webhook (resposta ${res.status}). O WhatsApp continua não conectado — tente de novo em instantes.`,
    );
  }
  let body = null;
  try {
    body = JSON.parse(bodyText);
  } catch {
    body = null;
  }
  const webhookId = extractWebhookId(body);
  if (!webhookId) {
    console.error("[MS Kapso] webhook criado sem id na resposta:", redactKapso(bodyText, [token, secret]));
    throw err(
      "A Kapso respondeu de um jeito inesperado ao registrar o webhook. O WhatsApp continua não conectado — tente de novo em instantes.",
    );
  }
  return { webhookId, secret: extractWebhookSecret(body) || secret };
}

// Melhor esforço: apaga o webhook na Kapso antes de desconectar/excluir.
// Nunca trava a operação se a Kapso falhar; só registra no log.
async function deleteKapsoWebhook(db, clinic, binding) {
  const token = kapsoTokenForClinic(db, clinic);
  const phoneNumberId =
    (binding && binding.phoneNumberId) || clinic.kapsoPhoneNumberId || "";
  const webhookId = (binding && binding.webhookId) || clinic.kapsoWebhookId || "";
  if (!token || !phoneNumberId || !webhookId) return;
  try {
    const res = await kapsoFetch(
      token,
      `/platform/v1/whatsapp/phone_numbers/${encodeURIComponent(phoneNumberId)}/webhooks/${encodeURIComponent(webhookId)}`,
      { method: "DELETE" },
    );
    console.error("[MS Kapso] apagar webhook clínica", clinic.id, "status", res.status);
  } catch (e) {
    console.error(
      "[MS Kapso] apagar webhook exceção clínica",
      clinic.id,
      e && e.message ? e.message : String(e),
    );
  }
}

// Envia texto pelo número da clínica. Devolve { ok, status } sem lançar;
// quem chama registra o resultado. Nunca loga token.
async function sendKapsoText({ token, phoneNumberId, to, recipient, text }) {
  const payload = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    type: "text",
    text: { body: String(text || "").slice(0, 4000) },
  };
  if (to) payload.to = to;
  else if (recipient) payload.recipient = recipient;
  try {
    const res = await kapsoFetch(
      token,
      `/meta/whatsapp/v24.0/${encodeURIComponent(phoneNumberId)}/messages`,
      { method: "POST", body: JSON.stringify(payload) },
    );
    const bodyText = await res.text().catch(() => "");
    if (!res.ok) {
      console.error("[MS Kapso] envio falhou", res.status, redactKapso(bodyText, [token]));
    }
    return { ok: res.ok, status: res.status };
  } catch (e) {
    console.error("[MS Kapso] envio exceção:", e && e.message ? e.message : String(e));
    return { ok: false, status: 0 };
  }
}

// --- Stripe (cobrança das clínicas) --------------------------------------
// Mesmo padrão da conta Kapso: a Maria cola a chave secreta UMA vez no
// painel das donas e o sistema faz o resto — valida a chave na Stripe,
// cria/atualiza o produto e o preço recorrente mensal a partir do valor
// do painel e registra o webhook. A chave e o segredo do webhook ficam
// só neste documento privado do backend; nunca aparecem em log nem
// voltam inteiros para o frontend (só os últimos 4 dígitos da chave).
// Sem chave salva a cobrança fica inativa: nenhum checkout é criado e
// nenhuma clínica é bloqueada por isso.
const STRIPE_API = "https://api.stripe.com";
const STRIPE_PRODUCT_NAME = "MS — Atendimento automático para clínicas";
const STRIPE_WEBHOOK_EVENTS = [
  "checkout.session.completed",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.paid",
  "invoice.payment_failed",
];
// Assinatura "viva" na Stripe (conta para o aviso ao trocar a chave e
// impede checkout duplicado para quem já assina).
const STRIPE_ACTIVE_STATUSES = ["active", "trialing", "past_due"];

function platformStripeKey(db) {
  return db && db.settings && typeof db.settings.stripeSecretKey === "string"
    ? db.settings.stripeSecretKey.trim()
    : "";
}

// "nao_conectada" | "teste" (sk_test_) | "real" (sk_live_)
function stripeModeOf(key) {
  if (!key) return "nao_conectada";
  if (key.startsWith("sk_test_")) return "teste";
  if (key.startsWith("sk_live_")) return "real";
  return "nao_conectada";
}

function stripeWebhookUrl() {
  return `${MS_PUBLIC_URL}/api/stripe-webhook`;
}

function redactStripe(text, secrets) {
  let out = String(text || "");
  for (const s of secrets || []) {
    if (s) out = out.split(s).join("[redigido]");
  }
  return out
    .replace(/sk_(test|live)_[A-Za-z0-9]+/g, "[chave-redigida]")
    .replace(/whsec_[A-Za-z0-9]+/g, "[segredo-redigido]")
    .slice(0, 500);
}

// Corpo application/x-www-form-urlencoded com chaves em colchetes, do
// jeito que a API da Stripe espera (metadata[clinicId]=..., etc.).
function stripeForm(params) {
  const form = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v === undefined || v === null || v === "") continue;
    form.append(k, String(v));
  }
  return form.toString();
}

// Chamada à API da Stripe. Devolve { status, body } sem lançar por
// status HTTP; lança erro em português só se não conseguir falar com a
// Stripe. A chave nunca vai para log.
async function stripeFetch(key, path, { method = "GET", params } = {}) {
  let res;
  try {
    res = await fetch(`${STRIPE_API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: "application/json",
        ...(params
          ? { "Content-Type": "application/x-www-form-urlencoded" }
          : {}),
      },
      body: params ? stripeForm(params) : undefined,
      signal: AbortSignal.timeout(10000),
    });
  } catch (e) {
    console.error(
      "[MS Stripe] exceção falando com a Stripe:",
      e && e.message ? e.message : String(e),
    );
    throw err(
      "Não foi possível falar com a Stripe agora. Confira sua conexão e tente de novo em instantes.",
    );
  }
  const text = await res.text().catch(() => "");
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  if (!res.ok) {
    console.error(
      "[MS Stripe]",
      method,
      path.split("?")[0],
      "resposta",
      res.status,
      redactStripe(text, [key]),
    );
  }
  return { status: res.status, ok: res.ok, body };
}

function stripeErrorMessage(result, fallback) {
  const code =
    result && result.body && result.body.error && result.body.error.code;
  if (result && (result.status === 401 || code === "api_key_expired")) {
    return "A Stripe não reconheceu esta chave. Confira se você copiou a chave secreta inteira em Developers → API keys (começa com sk_test_ ou sk_live_) e tente de novo.";
  }
  return fallback;
}

// Valida a chave e devolve a conta. Lança erro em português se inválida.
async function validateStripeKey(key) {
  const res = await stripeFetch(key, "/v1/account");
  if (!res.ok || !res.body || !res.body.id) {
    throw err(
      stripeErrorMessage(
        res,
        `A Stripe não confirmou esta chave agora (resposta ${res.status}). Tente de novo em instantes.`,
      ),
    );
  }
  return res.body;
}

// Garante o produto da MS na conta: reutiliza o guardado (se ainda
// existir nesta conta), senão procura um produto nosso já criado e, por
// fim, cria. Devolve o id do produto.
async function ensureStripeProduct(key, storedProductId) {
  if (storedProductId) {
    const got = await stripeFetch(
      key,
      `/v1/products/${encodeURIComponent(storedProductId)}`,
    );
    if (got.ok && got.body && got.body.id && got.body.active !== false) {
      if (got.body.name !== STRIPE_PRODUCT_NAME) {
        await stripeFetch(key, `/v1/products/${encodeURIComponent(got.body.id)}`, {
          method: "POST",
          params: { name: STRIPE_PRODUCT_NAME },
        });
      }
      return got.body.id;
    }
    // Produto guardado não existe nesta conta (chave trocada): segue
    // para procurar/criar, sem derrubar nada.
  }
  const list = await stripeFetch(key, "/v1/products?active=true&limit=100");
  if (list.ok && list.body && Array.isArray(list.body.data)) {
    const ours = list.body.data.find(
      (p) =>
        p &&
        ((p.metadata && p.metadata.ms_platform === "1") ||
          p.name === STRIPE_PRODUCT_NAME),
    );
    if (ours && ours.id) return ours.id;
  }
  const created = await stripeFetch(key, "/v1/products", {
    method: "POST",
    params: {
      name: STRIPE_PRODUCT_NAME,
      description: "Assinatura mensal da MS por clínica.",
      "metadata[ms_platform]": "1",
    },
  });
  if (!created.ok || !created.body || !created.body.id) {
    throw err(
      stripeErrorMessage(
        created,
        `A Stripe aceitou a chave, mas não confirmou a criação do produto (resposta ${created.status}). Tente de novo em instantes.`,
      ),
    );
  }
  return created.body.id;
}

// Garante um preço recorrente mensal (BRL) no valor atual do painel.
// Se o preço guardado já é esse valor, reutiliza; se o valor mudou,
// cria um preço NOVO (assinaturas existentes mantêm o preço delas) e
// passa a usá-lo nas novas assinaturas.
async function ensureStripePrice(key, productId, storedPriceId, amountCents) {
  if (storedPriceId) {
    const got = await stripeFetch(
      key,
      `/v1/prices/${encodeURIComponent(storedPriceId)}`,
    );
    const p = got.body;
    if (
      got.ok &&
      p &&
      p.id &&
      p.active !== false &&
      p.unit_amount === amountCents &&
      p.currency === "brl" &&
      p.recurring &&
      p.recurring.interval === "month" &&
      p.product === productId
    ) {
      return { priceId: p.id, created: false };
    }
  }
  const created = await stripeFetch(key, "/v1/prices", {
    method: "POST",
    params: {
      product: productId,
      unit_amount: amountCents,
      currency: "brl",
      "recurring[interval]": "month",
      nickname: `MS mensal ${brl(amountCents)}`,
      "metadata[ms_platform]": "1",
    },
  });
  if (!created.ok || !created.body || !created.body.id) {
    throw err(
      stripeErrorMessage(
        created,
        `A Stripe aceitou a chave, mas não confirmou a criação do preço mensal (resposta ${created.status}). Tente de novo em instantes.`,
      ),
    );
  }
  // Preço padrão do produto = preço atual (melhor esforço).
  await stripeFetch(key, `/v1/products/${encodeURIComponent(productId)}`, {
    method: "POST",
    params: { default_price: created.body.id },
  });
  return { priceId: created.body.id, created: true };
}

// Registra o webhook da MS na Stripe. Se já existir um endpoint nosso
// para esta URL e tivermos o segredo guardado dele, atualiza os eventos
// e reutiliza. O segredo (whsec_...) só é devolvido na criação: se o
// endpoint já existir sem segredo guardado, ele é apagado e recriado
// para obtermos o segredo. Duplicados nossos são removidos.
async function ensureStripeWebhook(key, storedWebhookId, storedSecret) {
  const url = stripeWebhookUrl();
  const eventParams = {};
  STRIPE_WEBHOOK_EVENTS.forEach((event, i) => {
    eventParams[`enabled_events[${i}]`] = event;
  });
  const list = await stripeFetch(key, "/v1/webhook_endpoints?limit=100");
  const ours =
    list.ok && list.body && Array.isArray(list.body.data)
      ? list.body.data.filter((w) => w && w.url === url)
      : [];
  const known = ours.find((w) => w.id === storedWebhookId);
  if (known && storedSecret) {
    const upd = await stripeFetch(
      key,
      `/v1/webhook_endpoints/${encodeURIComponent(known.id)}`,
      {
        method: "POST",
        params: { ...eventParams, disabled: "false" },
      },
    );
    if (!upd.ok) {
      throw err(
        stripeErrorMessage(
          upd,
          `A Stripe não confirmou a atualização do webhook (resposta ${upd.status}). Tente de novo em instantes.`,
        ),
      );
    }
    for (const extra of ours) {
      if (extra.id !== known.id) {
        await stripeFetch(
          key,
          `/v1/webhook_endpoints/${encodeURIComponent(extra.id)}`,
          { method: "DELETE" },
        );
      }
    }
    return { webhookId: known.id, secret: storedSecret };
  }
  for (const existing of ours) {
    await stripeFetch(
      key,
      `/v1/webhook_endpoints/${encodeURIComponent(existing.id)}`,
      { method: "DELETE" },
    );
  }
  const created = await stripeFetch(key, "/v1/webhook_endpoints", {
    method: "POST",
    params: {
      url,
      description: "MS — cobrança das clínicas",
      ...eventParams,
      "metadata[ms_platform]": "1",
    },
  });
  if (
    !created.ok ||
    !created.body ||
    !created.body.id ||
    !created.body.secret
  ) {
    throw err(
      stripeErrorMessage(
        created,
        `A Stripe aceitou a chave, mas não confirmou o registro do webhook (resposta ${created.status}). Tente de novo em instantes.`,
      ),
    );
  }
  return { webhookId: created.body.id, secret: created.body.secret };
}

// Sincroniza produto + preço + webhook com a chave dada e grava os ids
// nas configurações. Não toca em nenhuma clínica nem em assinatura
// existente. Se a conta/modo da chave é outra, os ids guardados da
// conta anterior são descartados (não existem na nova).
async function syncStripePlatform(db, key, account) {
  const sameAccount =
    db.settings.stripeAccountId &&
    account &&
    db.settings.stripeAccountId === account.id &&
    stripeModeOf(platformStripeKey(db)) === stripeModeOf(key);
  const productId = await ensureStripeProduct(
    key,
    sameAccount ? db.settings.stripeProductId : "",
  );
  const { priceId } = await ensureStripePrice(
    key,
    productId,
    sameAccount ? db.settings.stripePriceId : "",
    db.settings.monthlyPriceCents,
  );
  const webhook = await ensureStripeWebhook(
    key,
    sameAccount ? db.settings.stripeWebhookId : "",
    sameAccount ? db.settings.stripeWebhookSecret : "",
  );
  db.settings.stripeAccountId = account && account.id ? account.id : "";
  db.settings.stripeProductId = productId;
  db.settings.stripePriceId = priceId;
  db.settings.stripePriceCents = db.settings.monthlyPriceCents;
  db.settings.stripeWebhookId = webhook.webhookId;
  db.settings.stripeWebhookSecret = webhook.secret;
  return { productId, priceId, webhookId: webhook.webhookId };
}

// Depois que o valor mensal muda no painel: cria o novo preço na Stripe
// para as PRÓXIMAS assinaturas. Melhor esforço com aviso — o valor do
// painel é salvo de qualquer jeito e o checkout confere o preço antes
// de criar a sessão, então nada fica cobrando valor velho.
async function syncStripePriceAfterMonthlyChange(db) {
  const key = platformStripeKey(db);
  if (!key || !db.settings.stripeProductId) return "";
  if (db.settings.stripePriceCents === db.settings.monthlyPriceCents) {
    return "";
  }
  try {
    const { priceId } = await ensureStripePrice(
      key,
      db.settings.stripeProductId,
      db.settings.stripePriceId,
      db.settings.monthlyPriceCents,
    );
    db.settings.stripePriceId = priceId;
    db.settings.stripePriceCents = db.settings.monthlyPriceCents;
    console.error(
      "[MS Stripe] novo preço mensal criado para novas assinaturas:",
      brl(db.settings.monthlyPriceCents),
    );
    return "";
  } catch (e) {
    console.error(
      "[MS Stripe] não foi possível criar o novo preço agora:",
      e && e.message ? e.message : String(e),
    );
    return "O valor mensal foi salvo, mas a Stripe não confirmou o novo preço agora. Ele será criado automaticamente antes da próxima assinatura.";
  }
}

// --- eventos do webhook da Stripe -----------------------------------------
// A clínica é identificada pelo metadata clinicId (sessão de checkout e
// assinatura) e/ou pelo stripe_customer_id já guardado.
function stripeEventClinic(db, obj) {
  const metadata =
    obj && obj.metadata && typeof obj.metadata === "object"
      ? obj.metadata
      : {};
  const subDetails =
    obj &&
    obj.parent &&
    obj.parent.subscription_details &&
    typeof obj.parent.subscription_details === "object"
      ? obj.parent.subscription_details
      : {};
  const subMetadata =
    subDetails.metadata && typeof subDetails.metadata === "object"
      ? subDetails.metadata
      : {};
  const clinicId = Number(
    metadata.clinicId ||
      subMetadata.clinicId ||
      (obj && obj.client_reference_id) ||
      0,
  );
  if (Number.isInteger(clinicId) && clinicId > 0) {
    const byId = db.clinics.find((c) => c.id === clinicId);
    if (byId) return byId;
  }
  const customerId = stripeIdOf(obj && obj.customer);
  if (customerId) {
    return (
      db.clinics.find((c) => c.stripeCustomerId === customerId) || null
    );
  }
  return null;
}

function stripeIdOf(value) {
  if (typeof value === "string") return value.trim();
  if (value && typeof value === "object" && typeof value.id === "string") {
    return value.id.trim();
  }
  return "";
}

function stripeSubscriptionIdOf(obj) {
  if (!obj || typeof obj !== "object") return "";
  return (
    stripeIdOf(obj.subscription) ||
    stripeIdOf(
      obj.parent &&
        obj.parent.subscription_details &&
        obj.parent.subscription_details.subscription,
    ) ||
    (obj.object === "subscription" ? stripeIdOf(obj.id) : "")
  );
}

// Aplica um evento já verificado ao banco (mutação em memória; quem
// chama grava com withDb). Devolve um resumo para log, sem segredos.
function applyStripeEvent(db, event) {
  const type = String((event && event.type) || "");
  const obj =
    event && event.data && typeof event.data.object === "object"
      ? event.data.object
      : {};
  const clinic = stripeEventClinic(db, obj);
  if (!clinic) {
    console.error("[MS Stripe] evento sem clínica identificada:", type);
    return { applied: false, type };
  }
  if (typeof event.livemode === "boolean") {
    clinic.stripeLivemode = event.livemode;
  }
  const customerId = stripeIdOf(obj.customer);
  if (customerId) clinic.stripeCustomerId = customerId;
  const subscriptionId = stripeSubscriptionIdOf(obj);
  if (subscriptionId) clinic.stripeSubscriptionId = subscriptionId;

  const markActive = () => {
    clinic.stripeStatus = "active";
    if (clinic.lifetime !== 1) clinic.status = "ativa";
  };

  if (type === "checkout.session.completed") {
    if (obj.payment_status === "paid" || obj.payment_status === "no_payment_required") {
      markActive();
      // Registra o plano assinado (metadata do checkout): meses de
      // compromisso, valor mensal do plano e fim do compromisso.
      const meta = obj.metadata && typeof obj.metadata === "object" ? obj.metadata : {};
      const planMonths = [1, 3, 6, 12].includes(Number(meta.planMonths))
        ? Number(meta.planMonths)
        : 1;
      const planCents = Number(meta.planMonthlyPriceCents);
      clinic.planMonths = planMonths;
      clinic.planMonthlyPriceCents =
        Number.isInteger(planCents) && planCents > 0
          ? planCents
          : db.settings.monthlyPriceCents;
      clinic.monthlyPriceCents = clinic.planMonthlyPriceCents;
      clinic.commitmentEndsAt =
        planMonths > 1
          ? Date.now() + planMonths * 30 * 24 * 60 * 60 * 1000
          : null;
    } else if (!STRIPE_ACTIVE_STATUSES.includes(clinic.stripeStatus)) {
      clinic.stripeStatus = "incomplete";
    }
  } else if (type === "customer.subscription.updated") {
    const status = String(obj.status || "").trim();
    if (status) clinic.stripeStatus = status;
    if (status === "active" || status === "trialing") {
      if (clinic.lifetime !== 1 && clinic.status !== "bloqueada") {
        clinic.status = "ativa";
      }
    } else if (status === "canceled" || status === "incomplete_expired") {
      if (clinic.lifetime !== 1 && clinic.status === "ativa") {
        clinic.status = "trial";
      }
    }
    // past_due/unpaid: marca inadimplente, mas não bloqueia sozinho —
    // quem decide bloquear é a dona no painel.
  } else if (type === "customer.subscription.deleted") {
    clinic.stripeStatus = "canceled";
    if (clinic.lifetime !== 1 && clinic.status === "ativa") {
      clinic.status = "trial";
    }
  } else if (type === "invoice.paid") {
    markActive();
  } else if (type === "invoice.payment_failed") {
    clinic.stripeStatus = "past_due";
  } else {
    return { applied: false, type, clinicId: clinic.id };
  }
  console.error(
    "[MS Stripe] evento",
    type,
    "clínica",
    clinic.id,
    "assinatura",
    clinic.stripeStatus,
    clinic.stripeLivemode ? "(real)" : "(teste)",
  );
  return { applied: true, type, clinicId: clinic.id, stripeStatus: clinic.stripeStatus };
}

// Resposta da agente: mesma lógica do testAgent, extraída para função
// comum (o webhook da Kapso usa esta mesma função). Só informações do
// painel, sem inventar; sem IA, responde com as regras do painel.
async function agentReply(db, clinic, message, history) {
  const clinicId = clinic.id;
  const services = db.services.filter((s) => s.clinicId === clinicId && s.active === 1);
  const plans = db.clinicPlans.filter((p) => p.clinicId === clinicId && p.active === 1);
  const hist = Array.isArray(history) ? history.slice(-20) : [];
  const servicesText =
    services.length > 0
      ? services.map((s) => `- ${s.name}: ${brl(s.priceCents)} (duração ${s.durationMin} min)${s.description ? ` — ${s.description}` : ""}`).join("\n")
      : "Nenhum serviço cadastrado.";
  const plansText =
    plans.length > 0
      ? plans.map((p) => `- ${p.name}: ${brl(p.priceCents)}${p.description ? ` — ${p.description}` : ""}`).join("\n")
      : "Nenhum plano cadastrado.";
  const historyText = hist.map((h) => `${h.role === "patient" ? "Paciente" : clinic.attendantName}: ${h.text}`).join("\n");
  const system = `Você é ${clinic.attendantName}, a atendente virtual da clínica "${clinic.name}"${clinic.specialty ? ` (${clinic.specialty})` : ""}${clinic.city ? `, em ${clinic.city}` : ""}, atendendo um paciente no WhatsApp.

REGRAS INEGOCIÁVEIS:
- Use SOMENTE as informações abaixo. Nunca invente preços, horários, serviços, planos, endereços ou condições que não estejam aqui.
- Respostas CURTAS, estilo WhatsApp: 1 a 3 frases curtas, direto ao ponto. Nada de despejar todas as informações de uma vez; responda só o que foi perguntado e ofereça o próximo passo.
- Saudação ("oi", "bom dia"): cumprimente, apresente-se brevemente só na primeira mensagem e pergunte como pode ajudar. Nunca responda a uma saudação dizendo que vai confirmar algo com a equipe.
- Agendamento, preços e horários que estão nas informações abaixo: responda DIRETO com esses dados, sem dizer que vai confirmar com a equipe. Para agendar, ofereça o serviço e pergunte a preferência de dia/horário dentro do funcionamento.
- Horários: agrupe os dias com o mesmo horário ("de segunda a sexta, das 8h às 18h"), nunca liste dia por dia. Use hora amigável (8h, 18h30), não 08:00.
- "Vou confirmar com a equipe" SÓ para informação que realmente NÃO está abaixo — nunca para saudação, agendamento, preço ou horário cadastrados. Nesse caso, diga com educação que vai confirmar e que retornam em seguida — não chute.
- Cumpra sempre as regras definidas pelo dono da clínica.
- Seja acolhedora e clara, em português do Brasil. Não repita a apresentação em toda mensagem.

HORÁRIO DE FUNCIONAMENTO: ${formatHours(clinic.hoursJson)}

SERVIÇOS E PREÇOS:
${servicesText}

PLANOS DA CLÍNICA:
${plansText}

INFORMAÇÕES DA CLÍNICA (site oficial e painel):
${clinic.knowledge || "Nenhuma informação adicional cadastrada."}

REGRAS DEFINIDAS PELO DONO DA CLÍNICA:
${clinic.rules || "Nenhuma regra adicional cadastrada."}

CONTATO DA CLÍNICA: telefone/WhatsApp ${clinic.phone || "não informado"}, e-mail ${clinic.email || "não informado"}.

Responda SOMENTE com um JSON {"reply": "..."}.`;
  const ai = await aiComplete(system, `Conversa até aqui:\n${historyText || "(início da conversa)"}\n\nNova mensagem do paciente: ${message}`);
  if (ai) return ai;
  // Reserva sem IA: respostas curtas e diretas do painel. "Vou confirmar
  // com a equipe" só no fim, para o que realmente não está cadastrado.
  const lower = String(message || "").toLowerCase();
  const norm = lower.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const hours = formatHours(clinic.hoursJson);
  const hasHours = hours !== "Não informado.";
  const service = services.find((s) => lower.includes(s.name.toLowerCase()));
  const wantsSchedule = /agend|marcar|remarcar|consulta|tem vaga|horario disponivel/.test(norm);
  if (service && !wantsSchedule) {
    return `${service.name}: ${brl(service.priceCents)}, ${service.durationMin} min. Quer agendar?`;
  }
  if (wantsSchedule) {
    const chosen = service || (services.length === 1 ? services[0] : null);
    if (chosen) {
      const hoursPart = hasHours ? ` Funcionamos ${hours}.` : "";
      return `Claro! ${chosen.name} é ${brl(chosen.priceCents)} (${chosen.durationMin} min).${hoursPart} Qual dia e horário você prefere?`;
    }
    if (services.length > 1) {
      return `Claro! Temos: ${services.map((s) => s.name).join(", ")}. Qual você quer agendar?`;
    }
    return hasHours
      ? `Claro! Funcionamos ${hours}. Qual dia e horário você prefere?`
      : "Claro! Me diz seu nome e o dia e horário que você prefere?";
  }
  if (/horario|funcion|abre|fecha|atende|sabado|domingo|segunda|amanha/.test(norm)) {
    return hasHours
      ? `Funcionamos ${hours}. Quer agendar?`
      : "Vou confirmar nosso horário com a equipe e já te retorno, tá?";
  }
  if (/plano/.test(norm)) {
    return plans.length > 0
      ? `Temos: ${plans.map((p) => `${p.name} (${brl(p.priceCents)})`).join(", ")}. Quer saber mais de algum?`
      : "No momento não temos planos cadastrados. Posso ajudar com outra coisa?";
  }
  if (/preco|valor|quanto custa|quanto e/.test(norm)) {
    if (services.length === 1) {
      return `${services[0].name}: ${brl(services[0].priceCents)} (${services[0].durationMin} min). Quer agendar?`;
    }
    return services.length > 0
      ? `${services.map((s) => `${s.name}: ${brl(s.priceCents)}`).join("; ")}. Qual você quer?`
      : "Vou confirmar os valores com a equipe e já te retorno, tá?";
  }
  if (/endereco|onde fica|local/.test(norm)) {
    if (clinic.phone || clinic.email) {
      const contact = [clinic.phone, clinic.email].filter(Boolean).join(" · ");
      return `Você pode falar com a gente por aqui: ${contact}.`;
    }
    return "Vou confirmar o endereço com a equipe e já te retorno, tá?";
  }
  if (/^(oi+|ola|bom dia|boa tarde|boa noite|e ai|opa|alo)\b/.test(norm.trim()) && norm.trim().length <= 40) {
    return hist.length > 0
      ? "Oi! Como posso ajudar?"
      : `Oi! Aqui é ${clinic.attendantName}, da ${clinic.name}. Como posso ajudar?`;
  }
  return "Isso eu vou confirmar com a equipe e já te retorno, tá? Posso ajudar com agendamento, preços ou horários.";
}

// --- ações ---------------------------------------------------------------
// Cada ação recebe (db, args) e devolve o `data` da resposta. Ações de
// leitura usam readDb(); ações de escrita usam withDb() (lê, aplica e
// grava o documento). Erros lançados viram HTTP 400 { error }.

async function clearClinicWhatsAppBinding(db, clinic) {
  await deleteKapsoWebhook(db, clinic);
  clinic.kapsoApiToken = "";
  clinic.whatsappStatus = "nao_conectado";
  clinic.whatsappNumber = "";
  clinic.whatsappConnectedAt = null;
  clinic.kapsoPhoneNumberId = "";
  clinic.kapsoNumberType = "";
  clinic.kapsoWebhookId = "";
  clinic.kapsoWebhookSecret = "";
}

const Actions = {
  ping: {
    read: true,
    async handler(db) {
      const tokenPresent = Boolean(process.env.BLOB_READ_WRITE_TOKEN);
      let blobListStatus = null;
      let blobListError = "";
      if (process.env.MS_DB_FILE) {
        blobListStatus = "arquivo-local";
      } else if (tokenPresent) {
        try {
          const res = await fetch(`${BLOB_API}/?prefix=${encodeURIComponent(DB_PATHNAME)}&limit=1`, {
            headers: { Authorization: `Bearer ${process.env.BLOB_READ_WRITE_TOKEN}` },
            signal: AbortSignal.timeout(8000),
          });
          blobListStatus = res.status;
          if (!res.ok) blobListError = (await res.text()).slice(0, 200);
        } catch (e) {
          blobListError = String(e && e.message ? e.message : e).slice(0, 200);
        }
      }
      return {
        ok: true,
        store: process.env.MS_DB_FILE ? "arquivo-local" : "vercel-blob",
        clinics: db.clinics.length,
        owners: db.owners.length,
        version: db.version || 1,
        tokenPresent,
        blobListStatus,
        blobListError,
        dbUrlCached: Boolean(cachedDbUrl),
      };
    },
  },

  getPublicConfig: {
    read: true,
    async handler(db) {
      return {
        monthlyPriceCents: db.settings.monthlyPriceCents,
        trialDays: TRIAL_DAYS,
        plans: planOptions(db),
      };
    },
  },

  listClinics: {
    read: true,
    async handler(db) {
      const clinics = [];
      for (const row of [...db.clinics].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))) {
        const pats = db.patients.filter((p) => p.clinicId === row.id);
        const rev = db.revenueEntries.filter((r) => r.clinicId === row.id);
        const appts = db.appointments.filter((a) => a.clinicId === row.id);
        clinics.push({
          ...toClinic(row, db),
          patientsActive: pats.filter((p) => p.status === "ativo").length,
          patientsTotal: pats.length,
          revenueCents: rev.reduce((s, r) => s + r.amountCents, 0),
          upcomingAppointments: appts.filter(
            (a) => a.startsAt >= Date.now() && a.status !== "cancelado" && a.status !== "concluido",
          ).length,
        });
      }
      return { clinics };
    },
  },

  createClinic: {
    async handler(db, args) {
      const name = reqStr(args.name, { min: 1, max: 120, label: "o nome da clínica" });
      const passwordHash = args.password ? await hashPassword(String(args.password)) : "";
      const row = insertRow(db, "clinics", {
        ...newClinicDefaults(db),
        name,
        ownerName: optStr(args.ownerName, 120),
        email: optStr(args.email, 160),
        phone: optStr(args.phone, 40),
        specialty: optStr(args.specialty, 80),
        city: optStr(args.city, 80),
        websiteUrl: optStr(args.websiteUrl, 400),
        passwordHash,
      });
      return { id: row.id };
    },
  },

  registerClinic: {
    async handler(db, args) {
      const name = reqStr(args.name, { min: 1, max: 120, label: "o nome da clínica" });
      const email = reqEmail(args.email);
      const password = String(args.password || "");
      if (password.length < 6) throw err("A senha precisa ter pelo menos 6 caracteres.");
      if (password.length > 120) throw err("Senha muito longa.");
      const clash = db.clinics.find(
        (c) => (c.email || "").trim() !== "" && (c.email || "").trim().toLowerCase() === email.toLowerCase(),
      );
      if (clash) {
        throw err("Este e-mail já está cadastrado. Use a aba Entrar para acessar a sua conta.");
      }
      // O e-mail não pode ser o de um dono: o acesso dos donos é separado.
      const ownerClash = db.owners.find(
        (o) => (o.email || "").trim() !== "" && (o.email || "").trim().toLowerCase() === email.toLowerCase(),
      );
      if (ownerClash) {
        throw err("Este e-mail é do acesso dos donos da MS. Cadastre a clínica com outro e-mail.");
      }
      const passwordHash = await hashPassword(password);
      const row = insertRow(db, "clinics", {
        ...newClinicDefaults(db),
        name,
        ownerName: optStr(args.ownerName, 120),
        email,
        phone: optStr(args.phone, 40),
        passwordHash,
      });
      return { id: row.id, name: row.name };
    },
  },

  loginClinic: {
    read: true,
    async handler(db, args) {
      const email = reqStr(args.email, { min: 3, max: 160, label: "o e-mail" }).toLowerCase();
      const password = String(args.password || "");
      if (!password) throw err("Informe a sua senha.");
      // O e-mail é de um dono? Então não é login de clínica: orienta a
      // pessoa para o acesso dos donos, na mesma página de login, em vez
      // de um erro genérico.
      const owner = db.owners.find(
        (o) => (o.email || "").trim() !== "" && (o.email || "").trim().toLowerCase() === email,
      );
      if (owner) {
        throw err(
          "Este e-mail é do acesso dos donos da MS, não de uma clínica. Use o acesso dos donos nesta mesma página, logo abaixo do formulário.",
        );
      }
      const clinic = db.clinics.find(
        (c) => (c.email || "").trim() !== "" && (c.email || "").trim().toLowerCase() === email,
      );
      if (!clinic) throw err("E-mail ou senha incorretos. Confira e tente de novo.");
      if (clinic.status === "bloqueada") {
        throw err("Esta clínica está bloqueada no momento. Fale com a equipe da MS para regularizar o acesso.");
      }
      if (clinic.passwordHash) {
        const valid = await verifyPassword(password, clinic.passwordHash);
        if (!valid) throw err("E-mail ou senha incorretos. Confira e tente de novo.");
        return { ok: true, clinic: { id: clinic.id, name: clinic.name } };
      }
      // Clínica cadastrada antes das senhas: o primeiro login define a senha.
      // (Precisa gravar: esta ação é de leitura, então grava direto aqui.)
      if (password.length < 6) {
        throw err("Esta é a sua primeira entrada: crie uma senha com pelo menos 6 caracteres.");
      }
      const hash = await hashPassword(password);
      await withDb(async (wdb) => {
        const row = wdb.clinics.find((c) => c.id === clinic.id);
        if (row) row.passwordHash = hash;
        return { ok: true };
      });
      return { ok: true, clinic: { id: clinic.id, name: clinic.name } };
    },
  },

  updateClinic: {
    async handler(db, args) {
      const clinicId = reqId(args.clinicId, "clínica");
      const clinic = findClinic(db, clinicId);
      clinic.name = reqStr(args.name, { min: 1, max: 120, label: "o nome da clínica" });
      clinic.ownerName = optStr(args.ownerName, 120);
      clinic.email = optStr(args.email, 160);
      clinic.phone = optStr(args.phone, 40);
      clinic.specialty = optStr(args.specialty, 80);
      clinic.city = optStr(args.city, 80);
      clinic.websiteUrl = optStr(args.websiteUrl, 400);
      clinic.attendantName = reqStr(args.attendantName || "Maria", { min: 1, max: 60, label: "o nome da atendente" });
      clinic.knowledge = optStr(args.knowledge, 8000);
      clinic.rules = optStr(args.rules, 8000);
      clinic.hoursJson = optStr(args.hoursJson, 4000) || "[]";
      return { ok: true };
    },
  },

  getPlatformSettings: {
    read: true,
    async handler(db, args) {
      requireOwnerSession(db, args.ownerSessionToken);
      return platformSettingsView(db);
    },
  },

  setMonthlyPrice: {
    async handler(db, args) {
      requireOwnerSession(db, args.ownerSessionToken);
      db.settings.monthlyPriceCents = reqInt(args.monthlyPriceCents, {
        min: 0,
        max: 10000000,
        label: "valor mensal",
      });
      // Com a Stripe conectada, o novo valor vira um novo preço para as
      // próximas assinaturas (as existentes mantêm o preço delas).
      const stripeWarning = await syncStripePriceAfterMonthlyChange(db);
      return { ...platformSettingsView(db), stripeWarning };
    },
  },

  // Salva a chave secreta da Stripe da Maria: valida na Stripe, cria/
  // atualiza produto, preço mensal e webhook, e só então grava a chave.
  // Trocar de conta/modo com assinaturas vivas exige confirmação
  // explícita e nunca apaga o status das clínicas.
  setPlatformStripeKey: {
    async handler(db, args) {
      requireOwnerSession(db, args.ownerSessionToken);
      const key = reqStr(args.stripeSecretKey, {
        min: 8,
        max: 600,
        label: "a chave secreta da Stripe",
      });
      if (!/^sk_(test|live)_/.test(key)) {
        throw err(
          "Esta não parece a chave secreta da Stripe. Ela começa com sk_test_ (modo teste) ou sk_live_ (modo real) e fica em Developers → API keys, na sua conta Stripe.",
        );
      }
      const account = await validateStripeKey(key);
      const currentKey = platformStripeKey(db);
      const changingAccountOrMode =
        Boolean(currentKey) &&
        currentKey !== key &&
        (stripeModeOf(currentKey) !== stripeModeOf(key) ||
          (db.settings.stripeAccountId &&
            db.settings.stripeAccountId !== account.id));
      const activeClinics = db.clinics.filter((c) =>
        STRIPE_ACTIVE_STATUSES.includes(c.stripeStatus),
      );
      if (
        changingAccountOrMode &&
        activeClinics.length > 0 &&
        args.confirmReplace !== true
      ) {
        throw err(
          `Atenção: ${activeClinics.length} clínica(s) têm assinatura viva na conta/modo atual (${activeClinics
            .map((c) => c.name)
            .join(", ")}). Trocar a chave não cancela nem apaga essas assinaturas, mas os próximos pagamentos delas continuam na conta antiga e a MS passa a cobrar novas assinaturas pela nova chave. Marque a confirmação abaixo e salve de novo se for isso mesmo.`,
        );
      }
      await syncStripePlatform(db, key, account);
      db.settings.stripeSecretKey = key;
      db.settings.stripeKeyUpdatedAt = Date.now();
      console.error(
        "[MS Stripe] cobrança conectada em modo",
        stripeModeOf(key),
        "preço mensal",
        brl(db.settings.monthlyPriceCents),
      );
      return platformSettingsView(db);
    },
  },

  // Checkout da clínica: cria a sessão de assinatura na Stripe e devolve
  // a URL para o painel redirecionar. Sem Stripe conectada, aviso claro
  // e nada quebra — a clínica em teste continua funcionando.
  createCheckoutSession: {
    async handler(db, args) {
      const clinic = findClinic(db, reqId(args.clinicId, "clínica"));
      if (clinic.lifetime === 1) {
        throw err("Esta conta é vitalícia e não precisa de assinatura.");
      }
      const key = platformStripeKey(db);
      if (!key || !db.settings.stripeProductId) {
        throw err("A cobrança ainda não foi ativada. Fale com a equipe MS.");
      }
      if (
        STRIPE_ACTIVE_STATUSES.includes(clinic.stripeStatus) &&
        clinic.stripeSubscriptionId
      ) {
        throw err(
          clinic.stripeStatus === "past_due"
            ? "Sua assinatura está com pagamento atrasado. Fale com a equipe MS para regularizar."
            : "Esta clínica já tem uma assinatura ativa na MS.",
        );
      }
      // Plano escolhido pela clínica (1 = mensal sem compromisso, valor
      // padrão editável; 3/6/12 = cartão com compromisso, valor fixo).
      // Qualquer plano mantém o teste grátis de 7 dias no início.
      const planMonths = [1, 3, 6, 12].includes(Number(args.planMonths))
        ? Number(args.planMonths)
        : 1;
      const plan = planOptions(db).find((p) => p.months === planMonths);
      let priceId = "";
      if (planMonths === 1) {
        // Garante que o checkout cobra o valor ATUAL do painel, mesmo se a
        // criação do novo preço falhou quando o valor foi alterado.
        const warning = await syncStripePriceAfterMonthlyChange(db);
        if (warning || !db.settings.stripePriceId) {
          throw err(
            "Não foi possível preparar a cobrança agora. Tente de novo em instantes ou fale com a equipe MS.",
          );
        }
        priceId = db.settings.stripePriceId;
      } else {
        const ensured = await ensureStripePrice(
          key,
          db.settings.stripeProductId,
          db.settings.stripePlanPriceIds[String(planMonths)] || "",
          plan.monthlyPriceCents,
        );
        priceId = ensured.priceId;
        db.settings.stripePlanPriceIds[String(planMonths)] = priceId;
      }
      const params = {
        mode: "subscription",
        "line_items[0][price]": priceId,
        "line_items[0][quantity]": 1,
        client_reference_id: String(clinic.id),
        "metadata[clinicId]": String(clinic.id),
        "metadata[planMonths]": String(planMonths),
        "metadata[planMonthlyPriceCents]": String(plan.monthlyPriceCents),
        "subscription_data[metadata][clinicId]": String(clinic.id),
        "subscription_data[metadata][planMonths]": String(planMonths),
        "subscription_data[metadata][planMonthlyPriceCents]": String(plan.monthlyPriceCents),
        success_url: `${MS_PUBLIC_URL}/?assinatura=sucesso`,
        cancel_url: `${MS_PUBLIC_URL}/?assinatura=cancelada`,
        locale: "pt-BR",
      };
      const sameModeCustomer =
        clinic.stripeCustomerId &&
        typeof clinic.stripeLivemode === "boolean" &&
        clinic.stripeLivemode === (stripeModeOf(key) === "real");
      if (sameModeCustomer) {
        params.customer = clinic.stripeCustomerId;
      } else if (clinic.email) {
        params.customer_email = clinic.email;
      }
      const res = await stripeFetch(key, "/v1/checkout/sessions", {
        method: "POST",
        params,
      });
      if (!res.ok || !res.body || !res.body.url) {
        throw err(
          stripeErrorMessage(
            res,
            "Não foi possível abrir o pagamento agora. Tente de novo em instantes ou fale com a equipe MS.",
          ),
        );
      }
      console.error(
        "[MS Stripe] checkout criado para a clínica",
        clinic.id,
        "modo",
        stripeModeOf(key),
      );
      return { url: res.body.url };
    },
  },

  setPlatformKapsoToken: {
    async handler(db, args) {
      requireOwnerSession(db, args.ownerSessionToken);
      const token = reqStr(args.kapsoToken, {
        min: 8,
        max: 600,
        label: "a chave completa da Kapso",
      });
      const numbers = await fetchKapsoNumbers(token);
      const availableIds = new Set(numbers.map((n) => n.phoneNumberId).filter(Boolean));
      const boundMissing = db.clinics.filter(
        (c) =>
          c.whatsappStatus === "conectado" &&
          c.kapsoPhoneNumberId &&
          !availableIds.has(c.kapsoPhoneNumberId),
      );
      if (boundMissing.length > 0) {
        throw err(
          `Esta chave não enxerga o número já vinculado a ${boundMissing
            .map((c) => c.name)
            .join(", ")}. A chave atual foi mantida para não derrubar a conexão. Confira se a chave é do projeto Ms da sua conta Kapso.`,
        );
      }
      db.settings.kapsoApiToken = token;
      db.settings.kapsoTokenUpdatedAt = Date.now();
      for (const clinic of db.clinics) clinic.kapsoApiToken = "";
      console.error(
        "[MS Kapso] chave da plataforma atualizada; números na conta:",
        numbers.length,
      );
      return { ...platformSettingsView(db), numbersCount: numbers.length };
    },
  },

  listPlatformKapsoNumbers: {
    read: true,
    async handler(db, args) {
      requireOwnerSession(db, args.ownerSessionToken);
      const token = platformKapsoToken(db);
      if (!token) {
        return { ...platformSettingsView(db), numbers: [] };
      }
      const numbers = await fetchKapsoNumbers(token);
      return {
        ...platformSettingsView(db),
        numbers: numbers.map((n) => {
          const linked = db.clinics.find(
            (c) => c.kapsoPhoneNumberId && c.kapsoPhoneNumberId === n.phoneNumberId,
          );
          return {
            phoneNumberId: n.phoneNumberId,
            display: n.display || n.normalized,
            normalized: n.normalized,
            sandbox: n.sandbox,
            linkedClinicId: linked ? linked.id : null,
            linkedClinicName: linked ? linked.name : "",
          };
        }),
      };
    },
  },

  bindClinicWhatsApp: {
    async handler(db, args) {
      requireOwnerSession(db, args.ownerSessionToken);
      const clinic = findClinic(db, reqId(args.clinicId, "clínica"));
      const phoneNumberId = reqStr(args.phoneNumberId, {
        min: 1,
        max: 200,
        label: "o número para vincular",
      });
      const token = platformKapsoToken(db);
      if (!token) {
        throw err(
          "Primeiro salve a chave da conta Kapso da MS no painel das donas.",
        );
      }
      const numbers = await fetchKapsoNumbers(token);
      const chosen = numbers.find((n) => n.phoneNumberId === phoneNumberId);
      if (!chosen) {
        throw err(
          "Este número não aparece na conta Kapso da MS. Atualize a lista de números e tente de novo.",
        );
      }
      const other = db.clinics.find(
        (c) => c.id !== clinic.id && c.kapsoPhoneNumberId === chosen.phoneNumberId,
      );
      if (other) {
        throw err(
          `Este número já está vinculado a ${other.name}. Desvincule lá antes de usar nesta clínica.`,
        );
      }
      const oldBinding = {
        phoneNumberId: clinic.kapsoPhoneNumberId || "",
        webhookId: clinic.kapsoWebhookId || "",
      };
      const secret = clinic.kapsoWebhookSecret || newWebhookSecret();
      const registered = await registerKapsoWebhook({
        token,
        phoneNumberId: chosen.phoneNumberId,
        clinicId: clinic.id,
        secret,
      });
      if (
        oldBinding.phoneNumberId &&
        oldBinding.phoneNumberId !== chosen.phoneNumberId &&
        oldBinding.webhookId
      ) {
        await deleteKapsoWebhook(db, clinic, oldBinding);
      }
      clinic.kapsoApiToken = "";
      clinic.whatsappStatus = "conectado";
      clinic.whatsappNumber = chosen.display || chosen.normalized;
      clinic.whatsappConnectedAt = Date.now();
      clinic.kapsoPhoneNumberId = chosen.phoneNumberId;
      clinic.kapsoNumberType = chosen.sandbox ? "sandbox" : "production";
      clinic.kapsoWebhookId = registered.webhookId;
      clinic.kapsoWebhookSecret = registered.secret;
      console.error(
        "[MS Kapso] clínica",
        clinic.id,
        "vinculada em modo",
        clinic.kapsoNumberType,
      );
      return {
        ok: true,
        whatsappNumber: clinic.whatsappNumber,
        kapsoNumberType: clinic.kapsoNumberType,
      };
    },
  },

  unbindClinicWhatsApp: {
    async handler(db, args) {
      requireOwnerSession(db, args.ownerSessionToken);
      const clinic = findClinic(db, reqId(args.clinicId, "clínica"));
      await clearClinicWhatsAppBinding(db, clinic);
      return { ok: true };
    },
  },

  // Compatibilidade: o modelo antigo (clínica colando token) foi
  // encerrado. Nenhum token de clínica é aceito mais.
  connectWhatsApp: {
    async handler() {
      throw err(
        "Agora o número de WhatsApp da clínica é conectado pela equipe da MS. Fale com a MS para conectar o seu número.",
      );
    },
  },

  disconnectWhatsApp: {
    async handler(db, args) {
      requireOwnerSession(db, args.ownerSessionToken);
      const clinic = findClinic(db, reqId(args.clinicId, "clínica"));
      await clearClinicWhatsAppBinding(db, clinic);
      return { ok: true };
    },
  },

  setClinicStatus: {
    async handler(db, args) {
      const clinic = findClinic(db, reqId(args.clinicId, "clínica"));
      clinic.status = reqEnum(args.status, ["trial", "ativa", "bloqueada"], "status");
      return { ok: true };
    },
  },

  setClinicBilling: {
    async handler(db, args) {
      const clinic = findClinic(db, reqId(args.clinicId, "clínica"));
      clinic.planName = reqStr(args.planName, { min: 1, max: 80, label: "o nome do plano" });
      clinic.monthlyPriceCents = reqInt(args.monthlyPriceCents, { min: 0, label: "mensalidade" });
      clinic.lifetime = args.lifetime ? 1 : 0;
      return { ok: true };
    },
  },

  getOwners: {
    read: true,
    async handler(db) {
      const rows = [...db.owners].sort((a, b) => a.id - b.id);
      const paying = db.clinics.filter((c) => c.status === "ativa" && c.lifetime !== 1);
      const mrr = paying.reduce((s, c) => s + (c.monthlyPriceCents || 0), 0);
      let assigned = 0;
      const owners = rows.map((o, i) => {
        const share = i === rows.length - 1 ? mrr - assigned : Math.round((mrr * o.sharePercent) / 100);
        assigned += share;
        return {
          id: o.id,
          name: o.name,
          sharePercent: o.sharePercent,
          monthlyShareCents: share,
          // O cliente usa estes dois campos para saber se o acesso dos
          // donos já foi definido (e-mail + senha) ou se precisa mostrar
          // o formulário de definição do acesso.
          hasAccess: (o.email || "").trim() !== "" && (o.passwordHash || "").trim() !== "",
        };
      });
      return {
        owners,
        monthlyRevenueCents: mrr,
        payingClinics: paying.length,
        needsSetup: owners.some((o) => !o.hasAccess),
      };
    },
  },

  setOwnerAccess: {
    async handler(db, args) {
      const owners = args.owners;
      if (!Array.isArray(owners) || owners.length < 1 || owners.length > 4) {
        throw err("Informe os donos para definir o acesso.");
      }
      for (const o of owners) {
        const name = reqStr(o.name, { min: 1, max: 80, label: "o nome do dono" });
        const email = reqEmail(o.email);
        const password = String(o.password || "");
        if (password.length < 4 || password.length > 120) throw err("A senha do dono precisa ter de 4 a 120 caracteres.");
        const hash = await hashPassword(password);
        const existing = db.owners.find((r) => r.name.trim().toLowerCase() === name.toLowerCase());
        if (existing) {
          existing.email = email;
          existing.passwordHash = hash;
        } else {
          insertRow(db, "owners", { name, sharePercent: 50, email, passwordHash: hash });
        }
      }
      return { ok: true };
    },
  },

  loginAdmin: {
    read: true,
    async handler(db, args) {
      const email = reqStr(args.email, { min: 3, max: 160, label: "o e-mail" }).toLowerCase();
      const password = String(args.password || "");
      if (!password) throw err("Informe a sua senha.");
      const owner = db.owners.find(
        (r) => (r.email || "").trim() !== "" && (r.email || "").trim().toLowerCase() === email,
      );
      if (!owner) throw err("E-mail ou senha incorretos. Confira e tente de novo.");
      if (!owner.passwordHash) {
        throw err("O acesso dos donos ainda não foi definido. Use a opção de definir o acesso nesta mesma página.");
      }
      const valid = await verifyPassword(password, owner.passwordHash);
      if (!valid) throw err("E-mail ou senha incorretos. Confira e tente de novo.");
      return { ok: true, owner: { id: owner.id, name: owner.name, sharePercent: owner.sharePercent }, ownerSessionToken: issueOwnerSession(owner) };
    },
  },

  // Login único da MS, no mesmo formulário da página de login: confere o
  // e-mail e a senha primeiro contra os donos da MS e depois contra as
  // clínicas, e devolve quem entrou (dono ou clínica). Espelha a ação
  // `login` de source/server/src/actions.ts.
  login: {
    read: true,
    async handler(db, args) {
      const email = reqStr(args.email, { min: 3, max: 160, label: "o e-mail" }).toLowerCase();
      const password = String(args.password || "");
      if (!password) throw err("Informe a sua senha.");
      // 1) Donos da MS — mesmo e-mail + senha do acesso dos donos.
      const owner = db.owners.find(
        (r) => (r.email || "").trim() !== "" && (r.email || "").trim().toLowerCase() === email,
      );
      if (owner && owner.passwordHash) {
        const valid = await verifyPassword(password, owner.passwordHash);
        if (valid) {
          return { ok: true, kind: "dono", clinic: null, owner: { id: owner.id, name: owner.name, sharePercent: owner.sharePercent }, ownerSessionToken: issueOwnerSession(owner) };
        }
      }
      // 2) Clínicas — mesmas regras do loginClinic (bloqueio e primeira
      // entrada definindo a senha das clínicas antigas).
      const clinic = db.clinics.find(
        (c) => (c.email || "").trim() !== "" && (c.email || "").trim().toLowerCase() === email,
      );
      if (clinic) {
        if (clinic.status === "bloqueada") {
          throw err("Esta clínica está bloqueada no momento. Fale com a equipe da MS para regularizar o acesso.");
        }
        if (clinic.passwordHash) {
          const valid = await verifyPassword(password, clinic.passwordHash);
          if (!valid) throw err("E-mail ou senha incorretos. Confira e tente de novo.");
        } else {
          if (password.length < 6) {
            throw err("Esta é a sua primeira entrada: crie uma senha com pelo menos 6 caracteres.");
          }
          const hash = await hashPassword(password);
          await withDb(async (wdb) => {
            const row = wdb.clinics.find((c) => c.id === clinic.id);
            if (row) row.passwordHash = hash;
            return { ok: true };
          });
        }
        return { ok: true, kind: "clinica", clinic: { id: clinic.id, name: clinic.name }, owner: null, ownerSessionToken: "" };
      }
      throw err("E-mail ou senha incorretos. Confira e tente de novo.");
    },
  },

  deleteClinic: {
    async handler(db, args) {
      const clinicId = reqId(args.clinicId, "clínica");
      const clinic = findClinic(db, clinicId);
      await deleteKapsoWebhook(db, clinic);
      for (const t of ["services", "clinicPlans", "patients", "appointments", "revenueEntries", "outreach", "reminders", "captacao"]) {
        db[t] = db[t].filter((r) => r.clinicId !== clinicId);
      }
      db.clinics = db.clinics.filter((c) => c.id !== clinicId);
      return { ok: true };
    },
  },
};

Actions.getClinicPanel = {
  read: true,
  async handler(db, args) {
    const clinicId = reqId(args.clinicId, "clínica");
    const clinic = findClinic(db, clinicId);
    const remindersBefore = db.reminders.length;
    ensureReminders(db, clinicId);
    // ensureReminders pode ter criado lembretes: grava só se mudou algo.
    if (db.reminders.length !== remindersBefore) await saveDb(db);
    const services = db.services.filter((s) => s.clinicId === clinicId).sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const plans = db.clinicPlans.filter((p) => p.clinicId === clinicId).sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const patients = db.patients.filter((p) => p.clinicId === clinicId).sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const appointments = db.appointments.filter((a) => a.clinicId === clinicId).sort((a, b) => a.startsAt - b.startsAt);
    const revenue = [...db.revenueEntries.filter((r) => r.clinicId === clinicId)].sort((a, b) => b.id - a.id);
    const outreachRows = [...db.outreach.filter((o) => o.clinicId === clinicId)].sort((a, b) => b.id - a.id);
    const reminderRows = [...db.reminders.filter((r) => r.clinicId === clinicId)].sort((a, b) => (b.dueAt || 0) - (a.dueAt || 0));
    const patientName = new Map(patients.map((p) => [p.id, p.name]));
    const serviceName = new Map(services.map((s) => [s.id, s.name]));
    const apptById = new Map(appointments.map((a) => [a.id, a]));
    return {
      clinic: toClinic(clinic, db),
      services: services.map((s) => ({ id: s.id, name: s.name, priceCents: s.priceCents, durationMin: s.durationMin, description: s.description || "", active: s.active === 1 })),
      plans: plans.map((p) => ({ id: p.id, name: p.name, priceCents: p.priceCents, description: p.description || "", active: p.active === 1, patientsCount: patients.filter((pt) => pt.planId === p.id).length })),
      patients: patients.map((p) => ({ id: p.id, name: p.name, phone: p.phone || "", status: p.status, lastVisit: p.lastVisit || "", planId: p.planId ?? null, notes: p.notes || "" })),
      appointments: appointments.map((a) => ({ id: a.id, patientId: a.patientId, patientName: patientName.get(a.patientId) || "Paciente removido", serviceId: a.serviceId ?? null, serviceName: a.serviceId != null ? serviceName.get(a.serviceId) || "" : "", startsAt: iso(a.startsAt), status: a.status, notes: a.notes || "" })),
      revenue: revenue.map((r) => ({ id: r.id, description: r.description, amountCents: r.amountCents, paidOn: r.paidOn || "", category: r.category || "" })),
      outreach: outreachRows.map((o) => ({ id: o.id, patientId: o.patientId, patientName: patientName.get(o.patientId) || "Paciente removido", message: o.message, status: o.status, createdAt: iso(o.createdAt) })),
      captacao: [...(db.captacao || []).filter((c) => c.clinicId === clinicId)]
        .sort((a, b) => b.id - a.id)
        .map((c) => ({
          id: c.id,
          name: c.name,
          phone: c.phone,
          status: c.status,
          lastContactAt: iso(c.lastContactAt),
          createdAt: iso(c.createdAt),
        })),
      reminders: reminderRows.map((r) => {
        const appt = apptById.get(r.appointmentId);
        return {
          id: r.id,
          appointmentId: r.appointmentId,
          patientName: appt ? patientName.get(appt.patientId) || "Paciente removido" : "Paciente removido",
          serviceName: appt && appt.serviceId != null ? serviceName.get(appt.serviceId) || "" : "",
          startsAt: appt ? iso(appt.startsAt) : "",
          kind: r.kind,
          status: r.status,
        };
      }),
    };
  },
};

Actions.saveService = {
  async handler(db, args) {
    const clinicId = reqId(args.clinicId, "clínica");
    findClinic(db, clinicId);
    const name = reqStr(args.name, { min: 1, max: 120, label: "o nome do serviço" });
    const values = {
      name,
      priceCents: reqInt(args.priceCents, { min: 0, label: "preço" }),
      durationMin: reqInt(args.durationMin ?? 30, { min: 5, max: 1440, label: "duração" }),
      description: optStr(args.description, 500),
      active: args.active === false ? 0 : 1,
    };
    if (args.id) {
      const row = findInClinic(db, "services", clinicId, reqId(args.id, "serviço"), "Serviço não encontrado nesta clínica.");
      Object.assign(row, values);
      return { id: row.id };
    }
    const row = insertRow(db, "services", { clinicId, ...values });
    return { id: row.id };
  },
};

Actions.deleteService = {
  async handler(db, args) {
    const clinicId = reqId(args.clinicId, "clínica");
    const id = reqId(args.id, "serviço");
    db.services = db.services.filter((s) => !(s.id === id && s.clinicId === clinicId));
    return { ok: true };
  },
};

Actions.savePlan = {
  async handler(db, args) {
    const clinicId = reqId(args.clinicId, "clínica");
    findClinic(db, clinicId);
    const name = reqStr(args.name, { min: 1, max: 120, label: "o nome do plano" });
    const values = {
      name,
      priceCents: reqInt(args.priceCents, { min: 0, label: "preço" }),
      description: optStr(args.description, 500),
      active: args.active === false ? 0 : 1,
    };
    if (args.id) {
      const row = findInClinic(db, "clinicPlans", clinicId, reqId(args.id, "plano"), "Plano não encontrado nesta clínica.");
      Object.assign(row, values);
      return { id: row.id };
    }
    const row = insertRow(db, "clinicPlans", { clinicId, ...values });
    return { id: row.id };
  },
};

Actions.deletePlan = {
  async handler(db, args) {
    const clinicId = reqId(args.clinicId, "clínica");
    const id = reqId(args.id, "plano");
    findInClinic(db, "clinicPlans", clinicId, id, "Plano não encontrado nesta clínica.");
    for (const p of db.patients) {
      if (p.planId === id && p.clinicId === clinicId) p.planId = null;
    }
    db.clinicPlans = db.clinicPlans.filter((p) => !(p.id === id && p.clinicId === clinicId));
    return { ok: true };
  },
};

Actions.savePatient = {
  async handler(db, args) {
    const clinicId = reqId(args.clinicId, "clínica");
    findClinic(db, clinicId);
    const planId = args.planId == null ? null : reqId(args.planId, "plano");
    if (planId != null) findInClinic(db, "clinicPlans", clinicId, planId, "Plano não encontrado nesta clínica.");
    const values = {
      name: reqStr(args.name, { min: 1, max: 120, label: "o nome do paciente" }),
      phone: optStr(args.phone, 40),
      status: reqEnum(args.status || "ativo", ["ativo", "inativo"], "status"),
      lastVisit: optStr(args.lastVisit, 10),
      planId,
      notes: optStr(args.notes, 500),
    };
    if (args.id) {
      const row = findInClinic(db, "patients", clinicId, reqId(args.id, "paciente"), "Paciente não encontrado nesta clínica.");
      Object.assign(row, values);
      return { id: row.id };
    }
    const row = insertRow(db, "patients", { clinicId, ...values });
    return { id: row.id };
  },
};

Actions.deletePatient = {
  async handler(db, args) {
    const clinicId = reqId(args.clinicId, "clínica");
    const id = reqId(args.id, "paciente");
    db.patients = db.patients.filter((p) => !(p.id === id && p.clinicId === clinicId));
    return { ok: true };
  },
};

Actions.saveAppointment = {
  async handler(db, args) {
    const clinicId = reqId(args.clinicId, "clínica");
    findClinic(db, clinicId);
    const patientId = reqId(args.patientId, "paciente");
    findInClinic(db, "patients", clinicId, patientId, "Paciente não encontrado nesta clínica.");
    const serviceId = args.serviceId == null ? null : reqId(args.serviceId, "serviço");
    if (serviceId != null) findInClinic(db, "services", clinicId, serviceId, "Serviço não encontrado nesta clínica.");
    const when = new Date(String(args.startsAt || ""));
    if (Number.isNaN(when.getTime())) throw err("Data e hora da consulta inválidas.");
    const values = {
      patientId,
      serviceId,
      startsAt: when.getTime(),
      status: reqEnum(args.status || "agendado", ["agendado", "confirmado", "concluido", "cancelado", "faltou"], "status"),
      notes: optStr(args.notes, 500),
    };
    if (args.id) {
      const row = findInClinic(db, "appointments", clinicId, reqId(args.id, "consulta"), "Consulta não encontrada nesta clínica.");
      Object.assign(row, values);
      return { id: row.id };
    }
    const row = insertRow(db, "appointments", { clinicId, ...values });
    return { id: row.id };
  },
};

Actions.setAppointmentStatus = {
  async handler(db, args) {
    const clinicId = reqId(args.clinicId, "clínica");
    const id = reqId(args.id, "consulta");
    const appt = findInClinic(db, "appointments", clinicId, id, "Consulta não encontrada nesta clínica.");
    appt.status = reqEnum(args.status, ["agendado", "confirmado", "concluido", "cancelado", "faltou"], "status");
    if (appt.status === "concluido") {
      const day = new Date(appt.startsAt).toISOString().slice(0, 10);
      const patient = db.patients.find((p) => p.id === appt.patientId && p.clinicId === clinicId);
      if (patient) {
        patient.status = "ativo";
        patient.lastVisit = day;
      }
    }
    return { ok: true };
  },
};

Actions.deleteAppointment = {
  async handler(db, args) {
    const clinicId = reqId(args.clinicId, "clínica");
    const id = reqId(args.id, "consulta");
    findInClinic(db, "appointments", clinicId, id, "Consulta não encontrada nesta clínica.");
    db.reminders = db.reminders.filter((r) => !(r.appointmentId === id && r.clinicId === clinicId));
    db.appointments = db.appointments.filter((a) => !(a.id === id && a.clinicId === clinicId));
    return { ok: true };
  },
};

Actions.addRevenue = {
  async handler(db, args) {
    const clinicId = reqId(args.clinicId, "clínica");
    findClinic(db, clinicId);
    const row = insertRow(db, "revenueEntries", {
      clinicId,
      description: reqStr(args.description, { min: 1, max: 200, label: "a descrição" }),
      amountCents: reqInt(args.amountCents, { min: 1, label: "valor" }),
      paidOn: reqStr(args.paidOn, { min: 10, max: 10, label: "a data do pagamento" }),
      category: optStr(args.category, 60),
    });
    return { id: row.id };
  },
};

Actions.deleteRevenue = {
  async handler(db, args) {
    const clinicId = reqId(args.clinicId, "clínica");
    const id = reqId(args.id, "lançamento");
    db.revenueEntries = db.revenueEntries.filter((r) => !(r.id === id && r.clinicId === clinicId));
    return { ok: true };
  },
};

Actions.draftOutreach = {
  async handler(db, args) {
    const clinicId = reqId(args.clinicId, "clínica");
    const clinic = findClinic(db, clinicId);
    const patient = findInClinic(db, "patients", clinicId, reqId(args.patientId, "paciente"), "Paciente não encontrado nesta clínica.");
    const firstName = (patient.name || "").split(" ")[0] || patient.name;
    const system = `Você é ${clinic.attendantName}, a atendente da clínica "${clinic.name}". Escreva uma mensagem curta de WhatsApp convidando um paciente inativo para um retorno. Tom acolhedor, no máximo 4 linhas, sem inventar preços, promoções ou serviços. Responda SOMENTE com um JSON {"message": "..."}.`;
    const user = `Paciente: ${patient.name} (chame de ${firstName}), sem visitar a clínica${patient.lastVisit ? ` desde ${patient.lastVisit}` : ""}. Regras da clínica: ${clinic.rules || "nenhuma regra extra"}.`;
    const ai = await aiComplete(system, user);
    if (ai) return { message: ai };
    return {
      message: `Olá, ${firstName}! Aqui é ${clinic.attendantName}, da ${clinic.name}. Sentimos a sua falta por aqui — que tal marcar um retorno/avaliação? Me diga um dia e horário que funcione para você e eu já deixo reservado.`,
    };
  },
};

Actions.saveOutreach = {
  async handler(db, args) {
    const clinicId = reqId(args.clinicId, "clínica");
    findClinic(db, clinicId);
    const patientId = reqId(args.patientId, "paciente");
    findInClinic(db, "patients", clinicId, patientId, "Paciente não encontrado nesta clínica.");
    const row = insertRow(db, "outreach", {
      clinicId,
      patientId,
      message: reqStr(args.message, { min: 1, max: 2000, label: "a mensagem" }),
      status: "pendente",
    });
    return { id: row.id };
  },
};

Actions.setOutreachStatus = {
  async handler(db, args) {
    const clinicId = reqId(args.clinicId, "clínica");
    const id = reqId(args.id, "contato");
    const row = findInClinic(db, "outreach", clinicId, id, "Contato não encontrado nesta clínica.");
    row.status = reqEnum(args.status, ["pendente", "enviado", "respondido", "agendado"], "status");
    if (row.status === "agendado") {
      const patient = db.patients.find((p) => p.id === row.patientId && p.clinicId === clinicId);
      if (patient) patient.status = "ativo";
    }
    return { ok: true };
  },
};

Actions.markReminderSent = {
  async handler(db, args) {
    const clinicId = reqId(args.clinicId, "clínica");
    const id = reqId(args.id, "lembrete");
    const row = db.reminders.find((r) => r.id === id && r.clinicId === clinicId);
    if (row) row.status = "enviado";
    return { ok: true };
  },
};

// --- captação / reativação de clientes ------------------------------------
// A clínica importa contatos (nome + WhatsApp) de quem já foi paciente.
// Proteções: só contatos importados pela clínica, limite de envios por
// dia, primeiro contato só em horário comercial (seg–sex, 8h–18h,
// America/Fortaleza), parar na hora se a pessoa pedir e nunca repetir
// chamada para quem recusou (status nao_quer é definitivo).
const CAPTACAO_STATUS = ["aguardando", "contatado", "respondeu", "agendou", "nao_quer"];
function normalizePhoneBR(value) {
  let d = digitsOnly(value);
  if (d.startsWith("55") && d.length >= 12) d = d.slice(2);
  if (d.length !== 10 && d.length !== 11) return null;
  const ddd = d.slice(0, 2);
  if (!/^[1-9][0-9]$/.test(ddd)) return null;
  const rest = d.slice(2);
  if (rest.length === 9 && !rest.startsWith("9")) return null;
  return `+55${d}`;
}
function captacaoMessage(clinic, contact) {
  const firstName = (contact.name || "").split(" ")[0] || contact.name;
  return `Olá, ${firstName}! Aqui é ${clinic.attendantName || "Maria"}, da ${clinic.name}. Sentimos a sua falta por aqui — que tal marcar um retorno? Me diga um dia e horário que funcione para você e eu já deixo reservado. Se não quiser receber mensagens, é só responder PARAR.`;
}
function isBusinessHoursBR(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Fortaleza",
    weekday: "short",
    hour: "numeric",
    hour12: false,
  }).formatToParts(now);
  const weekday = parts.find((p) => p.type === "weekday")?.value;
  const hour = Number(parts.find((p) => p.type === "hour")?.value);
  return !["Sat", "Sun"].includes(weekday) && hour >= 8 && hour < 18;
}
function captacaoOnReply(db, clinic, fromPhone, text) {
  const phone = normalizePhoneBR(fromPhone);
  if (!phone || !Array.isArray(db.captacao)) return null;
  const contact = db.captacao.find(
    (c) => c.clinicId === clinic.id && c.phone === phone,
  );
  if (!contact) return null;
  const t = String(text || "").trim().toLowerCase();
  const optOut = /^(parar|pare|sair|stop|remover|não quero|nao quero|não me mande|nao me mande)\b/.test(t);
  if (optOut) {
    contact.status = "nao_quer";
    return { optOut: true, contact };
  }
  if (contact.status === "contatado" || contact.status === "aguardando") {
    contact.status = "respondeu";
  }
  return { optOut: false, contact };
}

Actions.importCaptacaoContacts = {
  async handler(db, args) {
    const clinicId = reqId(args.clinicId, "clínica");
    findClinic(db, clinicId);
    if (!Array.isArray(db.captacao)) db.captacao = [];
    const text = reqStr(args.text, { min: 1, max: 20000, label: "a lista de contatos" });
    let added = 0;
    let skipped = 0;
    const invalid = [];
    for (const line of text.split(/\r?\n/)) {
      const raw = line.trim();
      if (!raw) continue;
      const phoneMatch = raw.match(/(\+?\d[\d\s().-]{8,}\d)/);
      const phone = phoneMatch ? normalizePhoneBR(phoneMatch[1]) : null;
      if (!phone) {
        invalid.push(raw.slice(0, 60));
        continue;
      }
      const name =
        raw
          .replace(phoneMatch[1], "")
          .replace(/[,;\t|–—()]+/g, " ")
          .replace(/\s+/g, " ")
          .trim() || "Paciente";
      if (db.captacao.some((c) => c.clinicId === clinicId && c.phone === phone)) {
        skipped += 1;
        continue;
      }
      insertRow(db, "captacao", {
        clinicId,
        name: name.slice(0, 120),
        phone,
        status: "aguardando",
        lastContactAt: null,
      });
      added += 1;
    }
    return { added, skipped, invalid: invalid.slice(0, 10) };
  },
};

Actions.addCaptacaoContact = {
  async handler(db, args) {
    const clinicId = reqId(args.clinicId, "clínica");
    findClinic(db, clinicId);
    if (!Array.isArray(db.captacao)) db.captacao = [];
    const name = reqStr(args.name, { min: 1, max: 120, label: "o nome do contato" });
    const phone = normalizePhoneBR(args.phone);
    if (!phone) {
      throw err("Número inválido. Use DDD + número, ex.: (88) 99999-9999.");
    }
    if (db.captacao.some((c) => c.clinicId === clinicId && c.phone === phone)) {
      throw err("Este número já está na lista de captação.");
    }
    const row = insertRow(db, "captacao", {
      clinicId,
      name,
      phone,
      status: "aguardando",
      lastContactAt: null,
    });
    return { id: row.id };
  },
};

Actions.setCaptacaoConfig = {
  async handler(db, args) {
    const clinic = findClinic(db, reqId(args.clinicId, "clínica"));
    if (typeof args.ativa === "boolean") clinic.captacaoAtiva = args.ativa ? 1 : 0;
    if (args.limiteDia !== undefined) {
      clinic.captacaoLimiteDia = reqInt(args.limiteDia, {
        min: 1,
        max: 200,
        label: "o limite de envios por dia",
      });
    }
    return { ok: true, ativa: clinic.captacaoAtiva === 1, limiteDia: clinic.captacaoLimiteDia ?? 20 };
  },
};

Actions.setCaptacaoStatus = {
  async handler(db, args) {
    const clinicId = reqId(args.clinicId, "clínica");
    const row = findInClinic(db, "captacao", clinicId, reqId(args.id, "contato"), "Contato não encontrado nesta clínica.");
    row.status = reqEnum(args.status, CAPTACAO_STATUS, "status");
    return { ok: true };
  },
};

Actions.deleteCaptacaoContact = {
  async handler(db, args) {
    const clinicId = reqId(args.clinicId, "clínica");
    const id = reqId(args.id, "contato");
    findInClinic(db, "captacao", clinicId, id, "Contato não encontrado nesta clínica.");
    db.captacao = db.captacao.filter((c) => !(c.id === id && c.clinicId === clinicId));
    return { ok: true };
  },
};

// Inicia as chamadas da captação respeitando todas as proteções.
// simulate=true não envia nada: devolve quem seria chamado e a mensagem.
Actions.runCaptacao = {
  async handler(db, args) {
    const clinic = findClinic(db, reqId(args.clinicId, "clínica"));
    const simulate = args.simulate === true;
    if (!Array.isArray(db.captacao)) db.captacao = [];
    if (trialExpired(clinic)) {
      throw err("Seu teste grátis terminou e o atendimento está pausado. Assine em Perfil → Assinatura para reativar.");
    }
    if (clinic.captacaoAtiva !== 1 && !simulate) {
      return { sent: 0, reason: "pausada", detail: "As chamadas de captação estão pausadas. Ative para começar." };
    }
    if (!isBusinessHoursBR() && !simulate) {
      return { sent: 0, reason: "fora_de_horario", detail: "O primeiro contato só é feito em horário comercial (segunda a sexta, das 8h às 18h)." };
    }
    const limite = clinic.captacaoLimiteDia ?? 20;
    const todayKey = new Date().toLocaleDateString("en-CA", { timeZone: "America/Fortaleza" });
    const sentToday = db.captacao.filter(
      (c) =>
        c.clinicId === clinic.id &&
        c.lastContactAt &&
        new Date(c.lastContactAt).toLocaleDateString("en-CA", { timeZone: "America/Fortaleza" }) === todayKey,
    ).length;
    const remaining = Math.max(0, limite - sentToday);
    const queue = db.captacao
      .filter((c) => c.clinicId === clinic.id && c.status === "aguardando")
      .sort((a, b) => a.id - b.id)
      .slice(0, remaining);
    if (simulate) {
      return {
        simulate: true,
        wouldSend: queue.length,
        limiteDia: limite,
        sentToday,
        preview: queue.map((c) => ({ name: c.name, phone: c.phone, message: captacaoMessage(clinic, c) })),
      };
    }
    const token = kapsoTokenForClinic(db, clinic);
    if (!token || !clinic.kapsoPhoneNumberId) {
      throw err("O WhatsApp desta clínica ainda não está conectado. A equipe da MS conecta o número para as chamadas começarem.");
    }
    let sent = 0;
    for (const contact of queue) {
      const res = await sendKapsoText({
        token,
        phoneNumberId: clinic.kapsoPhoneNumberId,
        to: digitsOnly(contact.phone),
        recipient: "",
        text: captacaoMessage(clinic, contact),
      });
      if (res.ok) {
        contact.status = "contatado";
        contact.lastContactAt = Date.now();
        sent += 1;
      }
    }
    return { sent, limiteDia: limite, sentToday: sentToday + sent };
  },
};

function stripHtml(html) {
  return String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

Actions.importFromWebsite = {
  async handler(db, args) {
    const clinicId = reqId(args.clinicId, "clínica");
    const clinic = findClinic(db, clinicId);
    if (!clinic.websiteUrl.trim()) {
      throw err("Informe o site oficial da clínica nas configurações antes de importar.");
    }
    let res;
    try {
      res = await fetch(clinic.websiteUrl, {
        headers: { "User-Agent": "MS-atendimento/1.0 (+https://ms-maria-wislandia.vercel.app)", Accept: "text/html,application/xhtml+xml" },
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      throw err("Não foi possível abrir o site oficial da clínica agora. Confira o endereço nas configurações e tente de novo.");
    }
    if (!res.ok) {
      throw err(`O site oficial respondeu com erro (${res.status}). Confira o endereço nas configurações e tente de novo.`);
    }
    const html = await res.text();
    const text = stripHtml(html).slice(0, 8000);
    if (!text) {
      throw err("O site oficial foi aberto, mas não foi possível extrair informações dele. Confira o endereço nas configurações.");
    }
    clinic.knowledge = text;
    return { started: true, detail: "As informações do site oficial foram lidas e gravadas nas configurações da clínica." };
  },
};

Actions.applyWebsiteImport = {
  async handler(db, args) {
    const clinic = findClinic(db, reqId(args.clinicId, "clínica"));
    clinic.knowledge = reqStr(args.knowledge, { min: 1, max: 8000, label: "o texto extraído do site" });
    return { ok: true };
  },
};

Actions.testAgent = {
  async handler(db, args) {
    const clinicId = reqId(args.clinicId, "clínica");
    const clinic = findClinic(db, clinicId);
    const history = Array.isArray(args.history) ? args.history.slice(-20) : [];
    const message = reqStr(args.message, { min: 1, max: 1000, label: "a mensagem" });
    if (trialExpired(clinic)) {
      return {
        reply:
          "Seu teste grátis de 7 dias terminou e o atendimento automático está pausado. Para continuar, assine em Perfil → Assinatura.",
      };
    }
    const reply = await agentReply(db, clinic, message, history);
    return { reply };
  },
};


// --- despacho ------------------------------------------------------------
async function dispatch(action, args) {
  const def = Actions[action];
  if (!def) throw err(`Ação desconhecida: ${action}.`);
  const a = args && typeof args === "object" && !Array.isArray(args) ? args : {};
  if (def.read) {
    const db = await readDb();
    return def.handler(db, a);
  }
  return withDb(async (db) => def.handler(db, a));
}

// --- handler da função serverless (Vercel) -------------------------------
async function handleAction(req, res) {
  try {
    if (req.method !== "POST") {
      res.status(405).json({ error: "Método não permitido. Use POST." });
      return;
    }
    let body = req.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {
        body = null;
      }
    }
    if (!body || typeof body !== "object" || typeof body.action !== "string") {
      res.status(400).json({ error: "Pedido inválido: informe a ação." });
      return;
    }
    const data = await dispatch(body.action, body.args || {});
    res.status(200).json({ data });
  } catch (e) {
    // Erros de ação (senha incorreta, validação etc.) chegam aqui com a
    // mensagem em português: HTTP 400 e o cliente exibe a mensagem.
    // Erros inesperados de infra também viram 400 com mensagem genérica,
    // para o cliente nunca receber um 500 vazio.
    const msg = e instanceof Error ? e.message : "Erro inesperado no servidor.";
    const text = String(msg || "").replace(/^Error:\s*/, "").trim().slice(0, 500) || "Erro inesperado no servidor.";
    res.status(400).json({ error: text });
  }
}

module.exports = handleAction;
module.exports.default = handleAction;
// Internos compartilhados com api/kapso-webhook.js e
// api/stripe-webhook.js (mesmo banco e mesma lógica; sem duplicar código).
module.exports._ms = {
  readDb,
  withDb,
  agentReply,
  sendKapsoText,
  digitsOnly,
  kapsoTokenForClinic,
  platformStripeKey,
  applyStripeEvent,
  trialExpired,
  captacaoOnReply,
  dispatch,
};
