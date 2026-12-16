// Actions for MS — SaaS de atendimento automático para clínicas.
//
// Three surfaces share this backend:
//  - Página de vendas: createClinic (cadastro da clínica, status trial)
//  - Página de login: UM login só para todo mundo, no mesmo formulário —
//    a ação `login` confere o e-mail + senha primeiro contra os donos da
//    MS (Maria e Samuel, HASH PBKDF2 em owners.password_hash, gravado por
//    setOwnerAccess) e depois contra as clínicas; quem entra como dono
//    cai no painel dos donos, quem entra como clínica cai no painel dela.
//    (loginClinic e loginAdmin continuam existindo para compatibilidade;
//    a senha nunca fica em texto, só o hash.)
//  - Super admin (donos da MS): listClinics, setClinicStatus,
//    setClinicBilling — gerencia todas as clínicas
//  - Painel da clínica: dashboard, serviços, planos, pacientes,
//    agendamentos, faturamento, reativação, lembretes, configurações e
//    status do WhatsApp (somente leitura; quem vincula o número é a dona)
//    e o teste do agente (testAgent), que responde SOMENTE com os dados
//    gravados da clínica — regras, horários, serviços, preços e planos.
//
// Isolamento multi-loja: cada clínica é uma loja separada. Todas conectam
// pela conta Kapso única da MS; o vínculo do número, os pacientes, a
// agenda, os serviços, os planos,
// o faturamento, a reativação e os lembretes ficam gravados e são lidos
// SEMPRE filtrados pelo clinic_id daquela loja. Depois de conectada, a MS
// gerencia o painel inteiro e o WhatsApp automático somente daquela
// clínica, com os dados dela — nunca com dados de outra.
//
// Stripe (cobrança das clínicas): mesmo padrão da conta Kapso — a Maria
// cola a chave secreta uma vez no painel das donas e o sistema valida,
// cria produto/preço recorrente e registra o webhook. Sem chave, a
// cobrança fica inativa e nenhuma clínica é bloqueada. O webhook que
// recebe os eventos roda na Vercel (api/stripe-webhook.js).

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, asc, desc, eq } from "drizzle-orm";
import * as schema from "./schema";

const okResponse = z.object({ ok: z.literal(true) });
type OkResponse = z.infer<typeof okResponse>;

const clinicShape = z.object({
  id: z.number(),
  name: z.string(),
  ownerName: z.string(),
  email: z.string(),
  phone: z.string(),
  specialty: z.string(),
  city: z.string(),
  websiteUrl: z.string(),
  status: z.enum(["trial", "ativa", "bloqueada"]),
  trialEndsAt: z.string().nullable(),
  trialDaysLeft: z.number().nullable(),
  trialExpired: z.boolean(),
  planMonths: z.number().nullable(),
  planMonthlyPriceCents: z.number().nullable(),
  commitmentEndsAt: z.string().nullable(),
  planName: z.string(),
  monthlyPriceCents: z.number(),
  lifetime: z.boolean(),
  stripeStatus: z.string(),
  stripeCustomerId: z.string().nullable(),
  stripeSubscriptionId: z.string().nullable(),
  stripeLivemode: z.boolean().nullable(),
  stripeConfigured: z.boolean(),
  stripeMode: z.string(),
  attendantName: z.string(),
  knowledge: z.string(),
  rules: z.string(),
  hoursJson: z.string(),
  whatsappConnected: z.boolean(),
  whatsappStatus: z.string(),
  kapsoNumberType: z.string(),
  whatsappNumber: z.string(),
  kapsoTokenPreview: z.string(),
  whatsappConnectedAt: z.string().nullable(),
  captacaoAtiva: z.boolean(),
  captacaoLimiteDia: z.number(),
  createdAt: z.string(),
});

type ClinicRow = typeof schema.clinics.$inferSelect;

function toClinic(
  row: ClinicRow,
  settings?: PlatformSettingsRow,
): z.infer<typeof clinicShape> {
  const platformKapsoToken = settings?.kapsoApiToken ?? "";
  const stripeKey = settings?.stripeSecretKey.trim() ?? "";
  return {
    id: row.id,
    name: row.name,
    ownerName: row.ownerName,
    email: row.email,
    phone: row.phone,
    specialty: row.specialty,
    city: row.city,
    websiteUrl: row.websiteUrl,
    status: row.status,
    trialEndsAt: null,
    trialDaysLeft: null,
    trialExpired: false,
    planMonths: null,
    planMonthlyPriceCents: null,
    commitmentEndsAt: null,
    planName: row.planName,
    monthlyPriceCents: row.monthlyPriceCents,
    lifetime: row.lifetime === 1,
    stripeStatus: row.stripeStatus,
    stripeCustomerId: row.stripeCustomerId,
    stripeSubscriptionId: row.stripeSubscriptionId,
    stripeLivemode:
      row.stripeLivemode === null ? null : row.stripeLivemode === 1,
    stripeConfigured: Boolean(stripeKey),
    stripeMode: stripeModeOf(stripeKey),
    attendantName: row.attendantName,
    knowledge: row.knowledge,
    rules: row.rules,
    hoursJson: row.hoursJson,
    whatsappConnected:
      row.whatsappStatus === "conectado" &&
      (platformKapsoToken.trim() || row.kapsoApiToken.trim()).length > 0 &&
      row.kapsoPhoneNumberId.trim().length > 0 &&
      row.kapsoWebhookId.trim().length > 0,
    whatsappStatus: row.whatsappStatus,
    kapsoNumberType: row.kapsoNumberType,
    whatsappNumber: row.whatsappNumber,
    kapsoTokenPreview: "",
    whatsappConnectedAt: row.whatsappConnectedAt
      ? row.whatsappConnectedAt.toISOString()
      : null,
    captacaoAtiva: false,
    captacaoLimiteDia: 20,
    createdAt: row.createdAt.toISOString(),
  };
}

async function loadClinic(ctx: Ctx, clinicId: number) {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.clinics)
    .where(eq(schema.clinics.id, clinicId))
    .limit(1);
  const clinic = rows[0];
  if (!clinic) throw new Error("Clínica não encontrada.");
  return clinic;
}

// --- Isolamento por clínica/loja -------------------------------------
// Toda linha operacional pertence a UMA clínica. Nenhuma ação pode ler,
// usar ou alterar paciente, serviço, plano, consulta, contato ou lembrete
// de outra clínica — mesmo que receba o id de outra loja.
async function loadPatientInClinic(ctx: Ctx, clinicId: number, patientId: number) {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.patients)
    .where(
      and(
        eq(schema.patients.id, patientId),
        eq(schema.patients.clinicId, clinicId),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) throw new Error("Paciente não encontrado nesta clínica.");
  return row;
}

async function loadServiceInClinic(ctx: Ctx, clinicId: number, serviceId: number) {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.services)
    .where(
      and(
        eq(schema.services.id, serviceId),
        eq(schema.services.clinicId, clinicId),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) throw new Error("Serviço não encontrado nesta clínica.");
  return row;
}

async function loadPlanInClinic(ctx: Ctx, clinicId: number, planId: number) {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.clinicPlans)
    .where(
      and(
        eq(schema.clinicPlans.id, planId),
        eq(schema.clinicPlans.clinicId, clinicId),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) throw new Error("Plano não encontrado nesta clínica.");
  return row;
}

async function loadAppointmentInClinic(
  ctx: Ctx,
  clinicId: number,
  appointmentId: number,
) {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.appointments)
    .where(
      and(
        eq(schema.appointments.id, appointmentId),
        eq(schema.appointments.clinicId, clinicId),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) throw new Error("Consulta não encontrada nesta clínica.");
  return row;
}

async function loadOutreachInClinic(ctx: Ctx, clinicId: number, outreachId: number) {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.outreach)
    .where(
      and(
        eq(schema.outreach.id, outreachId),
        eq(schema.outreach.clinicId, clinicId),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) throw new Error("Contato não encontrado nesta clínica.");
  return row;
}

// Gera os lembretes de 24h e de 1h que já venceram para consultas futuras
// ainda não concluídas/canceladas. Idempotente: não duplica lembrete.
async function ensureReminders(ctx: Ctx, clinicId: number) {
  const db = ctx.db<typeof schema>();
  const now = Date.now();
  const upcoming = await db
    .select()
    .from(schema.appointments)
    .where(eq(schema.appointments.clinicId, clinicId));
  const existing = await db
    .select()
    .from(schema.reminders)
    .where(eq(schema.reminders.clinicId, clinicId));
  const have = new Set(existing.map((r) => `${r.appointmentId}:${r.kind}`));
  for (const appt of upcoming) {
    if (appt.status === "concluido" || appt.status === "cancelado") continue;
    const start = appt.startsAt.getTime();
    if (start <= now) continue;
    const kinds: Array<{ kind: "24h" | "1h"; due: number }> = [
      { kind: "24h", due: start - 24 * 60 * 60 * 1000 },
      { kind: "1h", due: start - 60 * 60 * 1000 },
    ];
    for (const k of kinds) {
      if (k.due <= now && !have.has(`${appt.id}:${k.kind}`)) {
        await db.insert(schema.reminders).values({
          clinicId,
          appointmentId: appt.id,
          kind: k.kind,
          dueAt: new Date(k.due),
        });
      }
    }
  }
}

function formatHours(hoursJson: string): string {
  try {
    const parsed = JSON.parse(hoursJson) as Array<{
      day?: string;
      open?: string;
      close?: string;
      closed?: boolean;
    }>;
    if (!Array.isArray(parsed) || parsed.length === 0) return "Não informado.";
    return parsed
      .map((h) =>
        h.closed
          ? `${h.day ?? ""}: fechado`
          : `${h.day ?? ""}: ${h.open ?? ""} às ${h.close ?? ""}`,
      )
      .join("; ");
  } catch {
    return "Não informado.";
  }
}

function brl(cents: number): string {
  return (cents / 100).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
}

// --- Acesso dos donos da MS (Super Admin) ------------------------------
// As senhas dos donos NUNCA são gravadas em texto: só o hash PBKDF2 com
// sal aleatório por dono fica no banco (owners.password_hash), no formato
// "pbkdf2$<iterações>$<sal base64>$<hash base64>". A senha em si não
// aparece em código, em painel nenhum e em nenhuma resposta de ação.
const PBKDF2_ITERATIONS = 100_000;

function bytesToB64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function b64ToBytes(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    key,
    256,
  );
  return `pbkdf2$${PBKDF2_ITERATIONS}$${bytesToB64(salt)}$${bytesToB64(new Uint8Array(bits))}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
  const iterations = Number(parts[1]);
  if (!Number.isFinite(iterations) || iterations <= 0) return false;
  const salt = b64ToBytes(parts[2] ?? "");
  const expected = parts[3] ?? "";
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    key,
    256,
  );
  const actual = bytesToB64(new Uint8Array(bits));
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) {
    diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

const DEFAULT_MONTHLY_PRICE_CENTS = 49990;
const KAPSO_API = "https://api.kapso.ai";
const MS_PUBLIC_URL = "https://ms-maria-wislandia.vercel.app";
const KAPSO_SANDBOX_DIGITS = "56920403095";

type PlatformSettingsRow = typeof schema.platformSettings.$inferSelect;
type OwnerRow = typeof schema.owners.$inferSelect;

async function loadPlatformSettings(ctx: Ctx): Promise<PlatformSettingsRow> {
  const db = ctx.db<typeof schema>();
  let rows = await db
    .select()
    .from(schema.platformSettings)
    .where(eq(schema.platformSettings.id, 1))
    .limit(1);
  if (!rows[0]) {
    await db.insert(schema.platformSettings).values({
      id: 1,
      monthlyPriceCents: DEFAULT_MONTHLY_PRICE_CENTS,
      kapsoApiToken: "",
      updatedAt: new Date(),
    });
    rows = await db
      .select()
      .from(schema.platformSettings)
      .where(eq(schema.platformSettings.id, 1))
      .limit(1);
  }
  let settings = rows[0]!;
  if (!settings.kapsoApiToken.trim()) {
    const clinics = await db.select().from(schema.clinics);
    const migrated = clinics
      .filter(
        (c) => c.whatsappStatus === "conectado" && c.kapsoApiToken.trim(),
      )
      .sort((a, b) => {
        if (a.id === 11) return -1;
        if (b.id === 11) return 1;
        return (
          (a.whatsappConnectedAt?.getTime() ?? 0) -
          (b.whatsappConnectedAt?.getTime() ?? 0)
        );
      })[0];
    if (migrated) {
      const token = migrated.kapsoApiToken.trim();
      await db
        .update(schema.platformSettings)
        .set({
          kapsoApiToken: token,
          kapsoTokenUpdatedAt: migrated.whatsappConnectedAt ?? new Date(),
          updatedAt: new Date(),
        })
        .where(eq(schema.platformSettings.id, 1));
      for (const clinic of clinics) {
        if (clinic.kapsoApiToken.trim() === token) {
          await db
            .update(schema.clinics)
            .set({ kapsoApiToken: "" })
            .where(eq(schema.clinics.id, clinic.id));
        }
      }
      settings = {
        ...settings,
        kapsoApiToken: token,
        kapsoTokenUpdatedAt: migrated.whatsappConnectedAt ?? new Date(),
      };
    }
  }
  return settings;
}

const platformSettingsShape = z.object({
  monthlyPriceCents: z.number(),
  kapsoConfigured: z.boolean(),
  kapsoTokenPreview: z.string(),
  kapsoTokenUpdatedAt: z.string().nullable(),
  stripeConfigured: z.boolean(),
  stripeMode: z.string(),
  stripeKeyPreview: z.string(),
  stripeKeyUpdatedAt: z.string().nullable(),
  stripePriceCents: z.number().nullable(),
  stripeWebhookConfigured: z.boolean(),
  stripeActiveSubscriptions: z.number(),
});

function platformSettingsView(
  settings: PlatformSettingsRow,
  stripeActiveSubscriptions = 0,
): z.infer<typeof platformSettingsShape> {
  const token = settings.kapsoApiToken.trim();
  const stripeKey = settings.stripeSecretKey.trim();
  return {
    monthlyPriceCents: settings.monthlyPriceCents,
    kapsoConfigured: Boolean(token),
    kapsoTokenPreview: token ? `••••••••${token.slice(-4)}` : "",
    kapsoTokenUpdatedAt: settings.kapsoTokenUpdatedAt
      ? settings.kapsoTokenUpdatedAt.toISOString()
      : null,
    // Só estado e últimos 4 dígitos — chave e segredo nunca voltam.
    stripeConfigured: Boolean(stripeKey),
    stripeMode: stripeModeOf(stripeKey),
    stripeKeyPreview: stripeKey ? `••••••••${stripeKey.slice(-4)}` : "",
    stripeKeyUpdatedAt: settings.stripeKeyUpdatedAt
      ? settings.stripeKeyUpdatedAt.toISOString()
      : null,
    stripePriceCents: settings.stripePriceCents,
    stripeWebhookConfigured: Boolean(settings.stripeWebhookSecret),
    stripeActiveSubscriptions,
  };
}

async function countStripeActiveSubscriptions(ctx: Ctx): Promise<number> {
  const db = ctx.db<typeof schema>();
  const clinics = await db.select().from(schema.clinics);
  return clinics.filter((c) =>
    STRIPE_ACTIVE_STATUSES.includes(c.stripeStatus),
  ).length;
}

function bytesToB64Url(bytes: Uint8Array): string {
  return bytesToB64(bytes)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}
function b64UrlToBytes(value: string): Uint8Array {
  const b64 = value.replace(/-/g, "+").replace(/_/g, "/");
  return b64ToBytes(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
}
async function ownerSessionSignature(
  owner: OwnerRow,
  payload: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(`${owner.passwordHash}|${owner.email}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(payload),
  );
  return bytesToB64Url(new Uint8Array(sig));
}
async function issueOwnerSession(owner: OwnerRow): Promise<string> {
  const payload = bytesToB64Url(
    new TextEncoder().encode(
      JSON.stringify({
        ownerId: owner.id,
        exp: Date.now() + 12 * 60 * 60 * 1000,
      }),
    ),
  );
  return `${payload}.${await ownerSessionSignature(owner, payload)}`;
}
async function requireOwnerSession(
  ctx: Ctx,
  token: string,
): Promise<OwnerRow> {
  const fail = () =>
    new Error("Sua sessão de dona expirou. Saia e entre de novo para continuar.");
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) throw fail();
  let data: { ownerId?: unknown; exp?: unknown };
  try {
    data = JSON.parse(new TextDecoder().decode(b64UrlToBytes(parts[0])));
  } catch {
    throw fail();
  }
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.owners)
    .where(eq(schema.owners.id, Number(data.ownerId)))
    .limit(1);
  const owner = rows[0];
  if (!owner?.passwordHash || !(Number(data.exp) > Date.now())) throw fail();
  const expected = await ownerSessionSignature(owner, parts[0]);
  if (parts[1].length !== expected.length) throw fail();
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= parts[1].charCodeAt(i) ^ expected.charCodeAt(i);
  }
  if (diff !== 0) throw fail();
  return owner;
}

type KapsoNumber = {
  phoneNumberId: string;
  display: string;
  normalized: string;
  sandbox: boolean;
};
function digitsOnly(v: string): string {
  return v.replace(/\D/g, "");
}
async function kapsoFetch(
  token: string,
  path: string,
  options: RequestInit = {},
): Promise<Response> {
  return fetch(`${KAPSO_API}${path}`, {
    ...options,
    headers: {
      "X-API-Key": token,
      Accept: "application/json",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers ?? {}),
    },
    signal: AbortSignal.timeout(15000),
  });
}
function parseKapsoNumbers(body: unknown): KapsoNumber[] {
  const raw =
    body && typeof body === "object"
      ? ((body as Record<string, unknown>).data ??
        (body as Record<string, unknown>).phone_numbers ??
        (body as Record<string, unknown>).items ??
        (Array.isArray(body) ? body : []))
      : [];
  if (!Array.isArray(raw)) return [];
  const out: KapsoNumber[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const phoneNumberId = String(
      rec.phone_number_id ?? rec.whatsapp_phone_number_id ?? rec.id ?? "",
    ).trim();
    const display =
      typeof rec.display_phone_number === "string"
        ? rec.display_phone_number
        : "";
    const normalized =
      typeof rec.display_phone_number_normalized === "string"
        ? digitsOnly(rec.display_phone_number_normalized)
        : digitsOnly(display);
    const name = String(rec.name ?? rec.verified_name ?? rec.display_name ?? "");
    const type = String(
      rec.type ?? rec.kind ?? rec.number_type ?? rec.environment ?? "",
    );
    const sandbox =
      rec.is_sandbox === true ||
      rec.sandbox === true ||
      /sandbox/i.test(`${type} ${name}`) ||
      normalized === KAPSO_SANDBOX_DIGITS;
    if (phoneNumberId || display) {
      out.push({ phoneNumberId, display, normalized, sandbox });
    }
  }
  return out;
}
async function fetchKapsoNumbers(token: string): Promise<KapsoNumber[]> {
  let res: Response;
  try {
    res = await kapsoFetch(token, "/platform/v1/whatsapp/phone_numbers", {
      method: "GET",
    });
  } catch {
    throw new Error(
      "Não foi possível falar com a Kapso agora. Confira sua conexão e tente de novo em instantes.",
    );
  }
  if (res.status === 401 || res.status === 403) {
    throw new Error(
      "A Kapso não reconheceu esta chave. Confira se você copiou a chave inteira criada em Integrate → API keys, no projeto Ms da sua conta, e tente de novo.",
    );
  }
  if (!res.ok) {
    throw new Error(
      `A Kapso não confirmou agora (resposta ${res.status}). Tente de novo em instantes.`,
    );
  }
  return parseKapsoNumbers(await res.json().catch(() => null));
}
function extractWebhookField(body: unknown, field: "id" | "secret_key"): string {
  if (!body || typeof body !== "object") return "";
  const rec = body as Record<string, any>;
  const candidates = [
    rec[field],
    rec.data?.[field],
    rec.webhook?.[field],
    rec.data?.webhook?.[field],
    rec.whatsapp_webhook?.[field],
    rec.data?.whatsapp_webhook?.[field],
  ];
  for (const c of candidates) {
    if (c != null && String(c).trim()) return String(c).trim();
  }
  return "";
}
async function registerKapsoWebhook(args: {
  token: string;
  phoneNumberId: string;
  clinicId: number;
  secret: string;
}): Promise<{ webhookId: string; secret: string }> {
  const url = `${MS_PUBLIC_URL}/api/kapso-webhook?clinicId=${args.clinicId}`;
  const payload = {
    kind: "kapso",
    url,
    secret_key: args.secret,
    events: ["whatsapp.message.received"],
    active: true,
    buffer_enabled: false,
    payload_version: "v2",
  };
  const base = `/platform/v1/whatsapp/phone_numbers/${encodeURIComponent(args.phoneNumberId)}/webhooks`;
  try {
    const listRes = await kapsoFetch(args.token, base, { method: "GET" });
    if (listRes.ok) {
      const listBody: any = await listRes.json().catch(() => null);
      const items = listBody?.data ?? listBody?.webhooks ?? listBody?.items ?? [];
      if (Array.isArray(items)) {
        const ours = items.find((w: any) => w?.url === url);
        const existingId = ours ? extractWebhookField(ours, "id") : "";
        if (existingId) {
          for (const method of ["PATCH", "PUT"]) {
            const upd = await kapsoFetch(
              args.token,
              `${base}/${encodeURIComponent(existingId)}`,
              { method, body: JSON.stringify({ whatsapp_webhook: payload }) },
            );
            if (upd.ok) {
              const updBody = await upd.json().catch(() => null);
              return {
                webhookId: existingId,
                secret: extractWebhookField(updBody, "secret_key") || args.secret,
              };
            }
            if (upd.status !== 404 && upd.status !== 405) {
              throw new Error(
                `A Kapso não confirmou a atualização do webhook (resposta ${upd.status}). O WhatsApp continua não conectado — tente de novo em instantes.`,
              );
            }
          }
        }
      }
    }
  } catch (e) {
    if (e instanceof Error && /Kapso não confirmou/.test(e.message)) throw e;
  }
  const res = await kapsoFetch(args.token, base, {
    method: "POST",
    body: JSON.stringify({ whatsapp_webhook: payload }),
  }).catch(() => null);
  if (!res) {
    throw new Error(
      "Não foi possível falar com a Kapso agora para registrar o webhook. O WhatsApp continua não conectado — tente de novo em instantes.",
    );
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(
      `A Kapso aceitou a chave e o número, mas não confirmou o webhook (resposta ${res.status}). O WhatsApp continua não conectado — tente de novo em instantes.`,
    );
  }
  const webhookId = extractWebhookField(body, "id");
  if (!webhookId) {
    throw new Error(
      "A Kapso respondeu de um jeito inesperado ao registrar o webhook. O WhatsApp continua não conectado — tente de novo em instantes.",
    );
  }
  return {
    webhookId,
    secret: extractWebhookField(body, "secret_key") || args.secret,
  };
}
async function deleteKapsoWebhook(
  token: string,
  phoneNumberId: string,
  webhookId: string,
): Promise<void> {
  if (!token || !phoneNumberId || !webhookId) return;
  await kapsoFetch(
    token,
    `/platform/v1/whatsapp/phone_numbers/${encodeURIComponent(phoneNumberId)}/webhooks/${encodeURIComponent(webhookId)}`,
    { method: "DELETE" },
  ).catch(() => null);
}
function newWebhookSecret(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

// --- Stripe (cobrança das clínicas) -----------------------------------
// Espelho de api/actions.js: a dona cola a chave secreta uma vez e o
// sistema valida, cria/atualiza produto e preço mensal e registra o
// webhook. Chave e segredo nunca aparecem em log nem voltam inteiros.
const STRIPE_API = "https://api.stripe.com";
const STRIPE_PRODUCT_NAME = "MS — Atendimento automático para clínicas";
const STRIPE_WEBHOOK_EVENTS = [
  "checkout.session.completed",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.paid",
  "invoice.payment_failed",
];
const STRIPE_ACTIVE_STATUSES = ["active", "trialing", "past_due"];

function stripeModeOf(key: string): string {
  if (key.startsWith("sk_test_")) return "teste";
  if (key.startsWith("sk_live_")) return "real";
  return "nao_conectada";
}

type StripeResult = {
  status: number;
  ok: boolean;
  body: Record<string, unknown> | null;
};

async function stripeFetch(
  key: string,
  path: string,
  options: { method?: string; params?: Record<string, string | number> } = {},
): Promise<StripeResult> {
  let res: Response;
  try {
    const form = new URLSearchParams();
    for (const [k, v] of Object.entries(options.params ?? {})) {
      if (v !== "") form.append(k, String(v));
    }
    res = await fetch(`${STRIPE_API}${path}`, {
      method: options.method ?? "GET",
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: "application/json",
        ...(options.params
          ? { "Content-Type": "application/x-www-form-urlencoded" }
          : {}),
      },
      body: options.params ? form.toString() : undefined,
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw new Error(
      "Não foi possível falar com a Stripe agora. Confira sua conexão e tente de novo em instantes.",
    );
  }
  const body = (await res.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  if (!res.ok) {
    console.error(
      "[MS Stripe]",
      options.method ?? "GET",
      path.split("?")[0],
      "resposta",
      res.status,
    );
  }
  return { status: res.status, ok: res.ok, body };
}

function stripeErrorMessage(result: StripeResult, fallback: string): string {
  const error = result.body?.error as { code?: string } | undefined;
  if (result.status === 401 || error?.code === "api_key_expired") {
    return "A Stripe não reconheceu esta chave. Confira se você copiou a chave secreta inteira em Developers → API keys (começa com sk_test_ ou sk_live_) e tente de novo.";
  }
  return fallback;
}

async function validateStripeKey(key: string): Promise<{ id: string }> {
  const res = await stripeFetch(key, "/v1/account");
  if (!res.ok || typeof res.body?.id !== "string") {
    throw new Error(
      stripeErrorMessage(
        res,
        `A Stripe não confirmou esta chave agora (resposta ${res.status}). Tente de novo em instantes.`,
      ),
    );
  }
  return { id: res.body.id };
}

async function ensureStripeProduct(
  key: string,
  storedProductId: string,
): Promise<string> {
  if (storedProductId) {
    const got = await stripeFetch(
      key,
      `/v1/products/${encodeURIComponent(storedProductId)}`,
    );
    if (got.ok && typeof got.body?.id === "string" && got.body.active !== false) {
      if (got.body.name !== STRIPE_PRODUCT_NAME) {
        await stripeFetch(key, `/v1/products/${encodeURIComponent(got.body.id)}`, {
          method: "POST",
          params: { name: STRIPE_PRODUCT_NAME },
        });
      }
      return got.body.id;
    }
  }
  const list = await stripeFetch(key, "/v1/products?active=true&limit=100");
  const data = Array.isArray(list.body?.data) ? list.body.data : [];
  const ours = data.find(
    (p: Record<string, unknown>) =>
      (p.metadata as { ms_platform?: string } | undefined)?.ms_platform ===
        "1" || p.name === STRIPE_PRODUCT_NAME,
  ) as { id?: string } | undefined;
  if (ours?.id) return ours.id;
  const created = await stripeFetch(key, "/v1/products", {
    method: "POST",
    params: {
      name: STRIPE_PRODUCT_NAME,
      description: "Assinatura mensal da MS por clínica.",
      "metadata[ms_platform]": "1",
    },
  });
  if (!created.ok || typeof created.body?.id !== "string") {
    throw new Error(
      stripeErrorMessage(
        created,
        `A Stripe aceitou a chave, mas não confirmou a criação do produto (resposta ${created.status}). Tente de novo em instantes.`,
      ),
    );
  }
  return created.body.id;
}

async function ensureStripePrice(
  key: string,
  productId: string,
  storedPriceId: string,
  amountCents: number,
): Promise<string> {
  if (storedPriceId) {
    const got = await stripeFetch(
      key,
      `/v1/prices/${encodeURIComponent(storedPriceId)}`,
    );
    const p = got.body;
    const recurring = p?.recurring as { interval?: string } | undefined;
    if (
      got.ok &&
      typeof p?.id === "string" &&
      p.active !== false &&
      p.unit_amount === amountCents &&
      p.currency === "brl" &&
      recurring?.interval === "month" &&
      p.product === productId
    ) {
      return p.id;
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
  if (!created.ok || typeof created.body?.id !== "string") {
    throw new Error(
      stripeErrorMessage(
        created,
        `A Stripe aceitou a chave, mas não confirmou a criação do preço mensal (resposta ${created.status}). Tente de novo em instantes.`,
      ),
    );
  }
  await stripeFetch(key, `/v1/products/${encodeURIComponent(productId)}`, {
    method: "POST",
    params: { default_price: created.body.id },
  });
  return created.body.id;
}

// O segredo do webhook só é devolvido na criação: endpoint nosso sem
// segredo guardado é apagado e recriado para obtermos o segredo.
async function ensureStripeWebhook(
  key: string,
  storedWebhookId: string,
  storedSecret: string,
): Promise<{ webhookId: string; secret: string }> {
  const url = `${MS_PUBLIC_URL}/api/stripe-webhook`;
  const eventParams: Record<string, string> = {};
  STRIPE_WEBHOOK_EVENTS.forEach((event, i) => {
    eventParams[`enabled_events[${i}]`] = event;
  });
  const list = await stripeFetch(key, "/v1/webhook_endpoints?limit=100");
  const data = Array.isArray(list.body?.data) ? list.body.data : [];
  const ours = data.filter(
    (w: Record<string, unknown>) => w.url === url,
  ) as Array<{ id: string }>;
  const known = ours.find((w) => w.id === storedWebhookId);
  if (known && storedSecret) {
    const upd = await stripeFetch(
      key,
      `/v1/webhook_endpoints/${encodeURIComponent(known.id)}`,
      { method: "POST", params: { ...eventParams, disabled: "false" } },
    );
    if (!upd.ok) {
      throw new Error(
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
    typeof created.body?.id !== "string" ||
    typeof created.body?.secret !== "string"
  ) {
    throw new Error(
      stripeErrorMessage(
        created,
        `A Stripe aceitou a chave, mas não confirmou o registro do webhook (resposta ${created.status}). Tente de novo em instantes.`,
      ),
    );
  }
  return { webhookId: created.body.id, secret: created.body.secret };
}

async function syncStripePlatform(
  ctx: Ctx,
  settings: PlatformSettingsRow,
  key: string,
  account: { id: string },
): Promise<void> {
  const sameAccount =
    settings.stripeAccountId !== "" &&
    settings.stripeAccountId === account.id &&
    stripeModeOf(settings.stripeSecretKey.trim()) === stripeModeOf(key);
  const productId = await ensureStripeProduct(
    key,
    sameAccount ? settings.stripeProductId : "",
  );
  const priceId = await ensureStripePrice(
    key,
    productId,
    sameAccount ? settings.stripePriceId : "",
    settings.monthlyPriceCents,
  );
  const webhook = await ensureStripeWebhook(
    key,
    sameAccount ? settings.stripeWebhookId : "",
    sameAccount ? settings.stripeWebhookSecret : "",
  );
  const db = ctx.db<typeof schema>();
  await db
    .update(schema.platformSettings)
    .set({
      stripeAccountId: account.id,
      stripeProductId: productId,
      stripePriceId: priceId,
      stripePriceCents: settings.monthlyPriceCents,
      stripeWebhookId: webhook.webhookId,
      stripeWebhookSecret: webhook.secret,
      updatedAt: new Date(),
    })
    .where(eq(schema.platformSettings.id, 1));
}

async function syncStripePriceAfterMonthlyChange(
  ctx: Ctx,
  settings: PlatformSettingsRow,
): Promise<string> {
  const key = settings.stripeSecretKey.trim();
  if (!key || !settings.stripeProductId) return "";
  if (settings.stripePriceCents === settings.monthlyPriceCents) return "";
  try {
    const priceId = await ensureStripePrice(
      key,
      settings.stripeProductId,
      settings.stripePriceId,
      settings.monthlyPriceCents,
    );
    const db = ctx.db<typeof schema>();
    await db
      .update(schema.platformSettings)
      .set({
        stripePriceId: priceId,
        stripePriceCents: settings.monthlyPriceCents,
        updatedAt: new Date(),
      })
      .where(eq(schema.platformSettings.id, 1));
    return "";
  } catch {
    return "O valor mensal foi salvo, mas a Stripe não confirmou o novo preço agora. Ele será criado automaticamente antes da próxima assinatura.";
  }
}

export const Actions = {
  getPublicConfig: defineAction({
    description: "Configuração pública da MS (valor mensal atual).",
    request: z.object({}),
    response: z.object({
      monthlyPriceCents: z.number(),
      trialDays: z.number(),
      plans: z.array(
        z.object({
          months: z.number(),
          monthlyPriceCents: z.number(),
          commitment: z.boolean(),
        }),
      ),
    }),
    async handler(ctx) {
      const settings = await loadPlatformSettings(ctx);
      return {
        monthlyPriceCents: settings.monthlyPriceCents,
        trialDays: 7,
        plans: [
          { months: 1, monthlyPriceCents: settings.monthlyPriceCents, commitment: false },
          { months: 3, monthlyPriceCents: 47499, commitment: true },
          { months: 6, monthlyPriceCents: 44999, commitment: true },
          { months: 12, monthlyPriceCents: 42499, commitment: true },
        ],
      };
    },
  }),

  // ---------------------------------------------------------- clínicas
  listClinics: defineAction({
    description: "Lista todas as clínicas do SaaS com contadores para o super admin.",
    request: z.object({}),
    response: z.object({
      clinics: z.array(
        clinicShape.extend({
          patientsActive: z.number(),
          patientsTotal: z.number(),
          revenueCents: z.number(),
          upcomingAppointments: z.number(),
        }),
      ),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const settings = await loadPlatformSettings(ctx);
      const rows = await db
        .select()
        .from(schema.clinics)
        .orderBy(desc(schema.clinics.createdAt));
      const clinics = [];
      for (const row of rows) {
        const pats = await db
          .select()
          .from(schema.patients)
          .where(eq(schema.patients.clinicId, row.id));
        const rev = await db
          .select()
          .from(schema.revenueEntries)
          .where(eq(schema.revenueEntries.clinicId, row.id));
        const appts = await db
          .select()
          .from(schema.appointments)
          .where(eq(schema.appointments.clinicId, row.id));
        clinics.push({
          ...toClinic(row, settings),
          patientsActive: pats.filter((p) => p.status === "ativo").length,
          patientsTotal: pats.length,
          revenueCents: rev.reduce((s, r) => s + r.amountCents, 0),
          upcomingAppointments: appts.filter(
            (a) =>
              a.startsAt.getTime() >= Date.now() &&
              a.status !== "cancelado" &&
              a.status !== "concluido",
          ).length,
        });
      }
      return { clinics };
    },
  }),

  createClinic: defineAction({
    description: "Cadastra uma nova clínica (página de vendas ou super admin), começando em teste.",
    request: z.object({
      name: z.string().trim().min(1).max(120),
      ownerName: z.string().trim().max(120).default(""),
      email: z.string().trim().max(160).default(""),
      phone: z.string().trim().max(40).default(""),
      specialty: z.string().trim().max(80).default(""),
      city: z.string().trim().max(80).default(""),
      websiteUrl: z.string().trim().max(400).default(""),
      password: z.string().min(6).max(120).optional(),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const settings = await loadPlatformSettings(ctx);
      const passwordHash = args.password ? await hashPassword(args.password) : "";
      const result = await db
        .insert(schema.clinics)
        .values({
          name: args.name,
          ownerName: args.ownerName,
          email: args.email,
          phone: args.phone,
          specialty: args.specialty,
          city: args.city,
          websiteUrl: args.websiteUrl,
          monthlyPriceCents: settings.monthlyPriceCents,
          passwordHash,
        })
        .returning({ id: schema.clinics.id });
      const inserted = result[0];
      if (!inserted) throw new Error("Não foi possível cadastrar a clínica.");
      ctx.invalidateQueries();
      return { id: inserted.id };
    },
  }),

  registerClinic: defineAction({
    description:
      "Cadastro simples da clínica na página de login/cadastro: nome, e-mail e senha. Cria a conta e já deixa entrar no painel.",
    request: z.object({
      name: z.string().trim().min(1, "Informe o nome da clínica.").max(120),
      ownerName: z.string().trim().max(120).default(""),
      email: z.string().trim().email("Informe um e-mail válido.").max(160),
      phone: z.string().trim().max(40).default(""),
      password: z.string().min(6, "A senha precisa ter pelo menos 6 caracteres.").max(120),
    }),
    response: z.object({ id: z.number(), name: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const existing = await db.select().from(schema.clinics);
      const clash = existing.find(
        (c) =>
          c.email.trim() !== "" &&
          c.email.trim().toLowerCase() === args.email.trim().toLowerCase(),
      );
      if (clash) {
        throw new Error(
          "Este e-mail já está cadastrado. Use a aba Entrar para acessar a sua conta.",
        );
      }
      const passwordHash = await hashPassword(args.password);
      const settings = await loadPlatformSettings(ctx);
      const result = await db
        .insert(schema.clinics)
        .values({
          name: args.name,
          ownerName: args.ownerName,
          email: args.email,
          phone: args.phone,
          monthlyPriceCents: settings.monthlyPriceCents,
          passwordHash,
        })
        .returning({ id: schema.clinics.id });
      const inserted = result[0];
      if (!inserted) throw new Error("Não foi possível criar a conta. Tente de novo.");
      ctx.invalidateQueries();
      return { id: inserted.id, name: args.name };
    },
  }),

  loginClinic: defineAction({
    description:
      "Login simples da clínica com e-mail e senha. Clínicas antigas sem senha gravada definem a senha neste primeiro login.",
    request: z.object({
      email: z.string().trim().min(3).max(160),
      password: z.string().min(1).max(120),
    }),
    response: z.object({
      ok: z.literal(true),
      clinic: z.object({ id: z.number(), name: z.string() }),
    }),
    async handler(
      ctx,
      args,
    ): Promise<{ ok: true; clinic: { id: number; name: string } }> {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.clinics);
      const clinic = rows.find(
        (c) =>
          c.email.trim() !== "" &&
          c.email.trim().toLowerCase() === args.email.trim().toLowerCase(),
      );
      if (!clinic) {
        throw new Error("E-mail ou senha incorretos. Confira e tente de novo.");
      }
      if (clinic.status === "bloqueada") {
        throw new Error(
          "Esta clínica está bloqueada no momento. Fale com a equipe da MS para regularizar o acesso.",
        );
      }
      if (clinic.passwordHash) {
        const valid = await verifyPassword(args.password, clinic.passwordHash);
        if (!valid) {
          throw new Error("E-mail ou senha incorretos. Confira e tente de novo.");
        }
      } else {
        // Clínica cadastrada antes das senhas: o primeiro login define a senha.
        if (args.password.length < 6) {
          throw new Error(
            "Esta é a sua primeira entrada: crie uma senha com pelo menos 6 caracteres.",
          );
        }
        const hash = await hashPassword(args.password);
        await db
          .update(schema.clinics)
          .set({ passwordHash: hash })
          .where(eq(schema.clinics.id, clinic.id));
      }
      return { ok: true, clinic: { id: clinic.id, name: clinic.name } };
    },
  }),

  updateClinic: defineAction({
    description: "Atualiza os dados e as configurações de uma clínica (painel administrativo).",
    request: z.object({
      clinicId: z.number().int().positive(),
      name: z.string().trim().min(1).max(120),
      ownerName: z.string().trim().max(120).default(""),
      email: z.string().trim().max(160).default(""),
      phone: z.string().trim().max(40).default(""),
      specialty: z.string().trim().max(80).default(""),
      city: z.string().trim().max(80).default(""),
      websiteUrl: z.string().trim().max(400).default(""),
      attendantName: z.string().trim().min(1).max(60).default("Maria"),
      knowledge: z.string().max(8000).default(""),
      rules: z.string().max(8000).default(""),
      hoursJson: z.string().max(4000).default("[]"),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<OkResponse> {
      const db = ctx.db<typeof schema>();
      await loadClinic(ctx, args.clinicId);
      await db
        .update(schema.clinics)
        .set({
          name: args.name,
          ownerName: args.ownerName,
          email: args.email,
          phone: args.phone,
          specialty: args.specialty,
          city: args.city,
          websiteUrl: args.websiteUrl,
          attendantName: args.attendantName,
          knowledge: args.knowledge,
          rules: args.rules,
          hoursJson: args.hoursJson,
        })
        .where(eq(schema.clinics.id, args.clinicId));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  getPlatformSettings: defineAction({
    description: "Configurações da plataforma para as donas (valor mensal e estado da conta Kapso).",
    request: z.object({ ownerSessionToken: z.string().max(2000) }),
    response: platformSettingsShape,
    async handler(ctx, args) {
      await requireOwnerSession(ctx, args.ownerSessionToken);
      return platformSettingsView(
        await loadPlatformSettings(ctx),
        await countStripeActiveSubscriptions(ctx),
      );
    },
  }),

  setMonthlyPrice: defineAction({
    description: "Altera o valor mensal padrão da MS (vendas e clínicas novas).",
    request: z.object({
      ownerSessionToken: z.string().max(2000),
      monthlyPriceCents: z.number().int().min(0).max(10000000),
    }),
    response: platformSettingsShape.extend({ stripeWarning: z.string() }),
    async handler(ctx, args) {
      await requireOwnerSession(ctx, args.ownerSessionToken);
      const db = ctx.db<typeof schema>();
      await loadPlatformSettings(ctx);
      await db
        .update(schema.platformSettings)
        .set({
          monthlyPriceCents: args.monthlyPriceCents,
          updatedAt: new Date(),
        })
        .where(eq(schema.platformSettings.id, 1));
      const settings = await loadPlatformSettings(ctx);
      const stripeWarning =
        await syncStripePriceAfterMonthlyChange(ctx, settings);
      ctx.invalidateQueries();
      return {
        ...platformSettingsView(
          await loadPlatformSettings(ctx),
          await countStripeActiveSubscriptions(ctx),
        ),
        stripeWarning,
      };
    },
  }),

  setPlatformStripeKey: defineAction({
    description:
      "Salva a chave secreta da Stripe da MS, validando e registrando produto, preço e webhook.",
    request: z.object({
      ownerSessionToken: z.string().max(2000),
      stripeSecretKey: z.string().trim().min(8).max(600),
      confirmReplace: z.boolean().default(false),
    }),
    response: platformSettingsShape,
    async handler(ctx, args) {
      await requireOwnerSession(ctx, args.ownerSessionToken);
      const key = args.stripeSecretKey;
      if (!/^sk_(test|live)_/.test(key)) {
        throw new Error(
          "Esta não parece a chave secreta da Stripe. Ela começa com sk_test_ (modo teste) ou sk_live_ (modo real) e fica em Developers → API keys, na sua conta Stripe.",
        );
      }
      const account = await validateStripeKey(key);
      const settings = await loadPlatformSettings(ctx);
      const currentKey = settings.stripeSecretKey.trim();
      const changingAccountOrMode =
        currentKey !== "" &&
        currentKey !== key &&
        (stripeModeOf(currentKey) !== stripeModeOf(key) ||
          (settings.stripeAccountId !== "" &&
            settings.stripeAccountId !== account.id));
      const db = ctx.db<typeof schema>();
      const clinics = await db.select().from(schema.clinics);
      const activeClinics = clinics.filter((c) =>
        STRIPE_ACTIVE_STATUSES.includes(c.stripeStatus),
      );
      if (
        changingAccountOrMode &&
        activeClinics.length > 0 &&
        !args.confirmReplace
      ) {
        throw new Error(
          `Atenção: ${activeClinics.length} clínica(s) têm assinatura viva na conta/modo atual (${activeClinics
            .map((c) => c.name)
            .join(", ")}). Trocar a chave não cancela nem apaga essas assinaturas, mas os próximos pagamentos delas continuam na conta antiga e a MS passa a cobrar novas assinaturas pela nova chave. Marque a confirmação abaixo e salve de novo se for isso mesmo.`,
        );
      }
      await syncStripePlatform(ctx, settings, key, account);
      await db
        .update(schema.platformSettings)
        .set({
          stripeSecretKey: key,
          stripeKeyUpdatedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(schema.platformSettings.id, 1));
      ctx.invalidateQueries();
      return platformSettingsView(
        await loadPlatformSettings(ctx),
        activeClinics.length,
      );
    },
  }),

  createCheckoutSession: defineAction({
    description:
      "Cria a sessão de checkout de assinatura da clínica na Stripe.",
    request: z.object({
      clinicId: z.number().int().positive(),
      planMonths: z.number().int().optional(),
    }),
    response: z.object({ url: z.string() }),
    async handler(ctx, args) {
      const clinic = await loadClinic(ctx, args.clinicId);
      if (clinic.lifetime === 1) {
        throw new Error("Esta conta é vitalícia e não precisa de assinatura.");
      }
      let settings = await loadPlatformSettings(ctx);
      const key = settings.stripeSecretKey.trim();
      if (!key || !settings.stripeProductId) {
        throw new Error(
          "A cobrança ainda não foi ativada. Fale com a equipe MS.",
        );
      }
      if (
        STRIPE_ACTIVE_STATUSES.includes(clinic.stripeStatus) &&
        clinic.stripeSubscriptionId
      ) {
        throw new Error(
          clinic.stripeStatus === "past_due"
            ? "Sua assinatura está com pagamento atrasado. Fale com a equipe MS para regularizar."
            : "Esta clínica já tem uma assinatura ativa na MS.",
        );
      }
      const warning = await syncStripePriceAfterMonthlyChange(ctx, settings);
      settings = await loadPlatformSettings(ctx);
      if (warning || !settings.stripePriceId) {
        throw new Error(
          "Não foi possível preparar a cobrança agora. Tente de novo em instantes ou fale com a equipe MS.",
        );
      }
      const params: Record<string, string | number> = {
        mode: "subscription",
        "line_items[0][price]": settings.stripePriceId,
        "line_items[0][quantity]": 1,
        client_reference_id: String(clinic.id),
        "metadata[clinicId]": String(clinic.id),
        "subscription_data[metadata][clinicId]": String(clinic.id),
        success_url: `${MS_PUBLIC_URL}/?assinatura=sucesso`,
        cancel_url: `${MS_PUBLIC_URL}/?assinatura=cancelada`,
        locale: "pt-BR",
      };
      const sameModeCustomer =
        clinic.stripeCustomerId &&
        clinic.stripeLivemode !== null &&
        (clinic.stripeLivemode === 1) === (stripeModeOf(key) === "real");
      if (sameModeCustomer && clinic.stripeCustomerId) {
        params.customer = clinic.stripeCustomerId;
      } else if (clinic.email) {
        params.customer_email = clinic.email;
      }
      const res = await stripeFetch(key, "/v1/checkout/sessions", {
        method: "POST",
        params,
      });
      if (!res.ok || typeof res.body?.url !== "string") {
        throw new Error(
          stripeErrorMessage(
            res,
            "Não foi possível abrir o pagamento agora. Tente de novo em instantes ou fale com a equipe MS.",
          ),
        );
      }
      return { url: res.body.url };
    },
  }),

  setPlatformKapsoToken: defineAction({
    description: "Salva a chave única da conta Kapso da MS, validando na Kapso.",
    request: z.object({
      ownerSessionToken: z.string().max(2000),
      kapsoToken: z.string().trim().min(8).max(600),
    }),
    response: platformSettingsShape.extend({ numbersCount: z.number() }),
    async handler(ctx, args) {
      await requireOwnerSession(ctx, args.ownerSessionToken);
      const numbers = await fetchKapsoNumbers(args.kapsoToken);
      const db = ctx.db<typeof schema>();
      const clinics = await db.select().from(schema.clinics);
      const available = new Set(numbers.map((n) => n.phoneNumberId));
      const missing = clinics.filter(
        (c) =>
          c.whatsappStatus === "conectado" &&
          c.kapsoPhoneNumberId &&
          !available.has(c.kapsoPhoneNumberId),
      );
      if (missing.length > 0) {
        throw new Error(
          `Esta chave não enxerga o número já vinculado a ${missing.map((c) => c.name).join(", ")}. A chave atual foi mantida para não derrubar a conexão. Confira se a chave é do projeto Ms da sua conta Kapso.`,
        );
      }
      await loadPlatformSettings(ctx);
      await db
        .update(schema.platformSettings)
        .set({
          kapsoApiToken: args.kapsoToken,
          kapsoTokenUpdatedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(schema.platformSettings.id, 1));
      for (const clinic of clinics) {
        if (clinic.kapsoApiToken) {
          await db
            .update(schema.clinics)
            .set({ kapsoApiToken: "" })
            .where(eq(schema.clinics.id, clinic.id));
        }
      }
      ctx.invalidateQueries();
      return {
        ...platformSettingsView(await loadPlatformSettings(ctx)),
        numbersCount: numbers.length,
      };
    },
  }),

  listPlatformKapsoNumbers: defineAction({
    description: "Lista os números da conta Kapso da MS e o vínculo de cada um.",
    request: z.object({ ownerSessionToken: z.string().max(2000) }),
    response: platformSettingsShape.extend({
      numbers: z.array(
        z.object({
          phoneNumberId: z.string(),
          display: z.string(),
          normalized: z.string(),
          sandbox: z.boolean(),
          linkedClinicId: z.number().nullable(),
          linkedClinicName: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      await requireOwnerSession(ctx, args.ownerSessionToken);
      const settings = await loadPlatformSettings(ctx);
      const view = platformSettingsView(settings);
      if (!settings.kapsoApiToken.trim()) return { ...view, numbers: [] };
      const numbers = await fetchKapsoNumbers(settings.kapsoApiToken.trim());
      const db = ctx.db<typeof schema>();
      const clinics = await db.select().from(schema.clinics);
      return {
        ...view,
        numbers: numbers.map((n) => {
          const linked = clinics.find(
            (c) => c.kapsoPhoneNumberId === n.phoneNumberId,
          );
          return {
            ...n,
            linkedClinicId: linked ? linked.id : null,
            linkedClinicName: linked ? linked.name : "",
          };
        }),
      };
    },
  }),

  bindClinicWhatsApp: defineAction({
    description: "Vincula um número da conta Kapso da MS a uma clínica e registra o webhook.",
    request: z.object({
      ownerSessionToken: z.string().max(2000),
      clinicId: z.number().int().positive(),
      phoneNumberId: z.string().trim().min(1).max(200),
    }),
    response: z.object({
      ok: z.literal(true),
      whatsappNumber: z.string(),
      kapsoNumberType: z.string(),
    }),
    async handler(ctx, args) {
      await requireOwnerSession(ctx, args.ownerSessionToken);
      const clinic = await loadClinic(ctx, args.clinicId);
      const settings = await loadPlatformSettings(ctx);
      const token = settings.kapsoApiToken.trim();
      if (!token) {
        throw new Error(
          "Primeiro salve a chave da conta Kapso da MS no painel das donas.",
        );
      }
      const numbers = await fetchKapsoNumbers(token);
      const chosen = numbers.find((n) => n.phoneNumberId === args.phoneNumberId);
      if (!chosen) {
        throw new Error(
          "Este número não aparece na conta Kapso da MS. Atualize a lista de números e tente de novo.",
        );
      }
      const db = ctx.db<typeof schema>();
      const clinics = await db.select().from(schema.clinics);
      const other = clinics.find(
        (c) =>
          c.id !== clinic.id &&
          c.kapsoPhoneNumberId === chosen.phoneNumberId,
      );
      if (other) {
        throw new Error(
          `Este número já está vinculado a ${other.name}. Desvincule lá antes de usar nesta clínica.`,
        );
      }
      const registered = await registerKapsoWebhook({
        token,
        phoneNumberId: chosen.phoneNumberId,
        clinicId: clinic.id,
        secret: clinic.kapsoWebhookSecret || newWebhookSecret(),
      });
      if (
        clinic.kapsoPhoneNumberId &&
        clinic.kapsoPhoneNumberId !== chosen.phoneNumberId &&
        clinic.kapsoWebhookId
      ) {
        await deleteKapsoWebhook(
          token,
          clinic.kapsoPhoneNumberId,
          clinic.kapsoWebhookId,
        );
      }
      const kapsoNumberType = chosen.sandbox ? "sandbox" : "production";
      const whatsappNumber = chosen.display || chosen.normalized;
      await db
        .update(schema.clinics)
        .set({
          kapsoApiToken: "",
          whatsappStatus: "conectado",
          whatsappNumber,
          whatsappConnectedAt: new Date(),
          kapsoPhoneNumberId: chosen.phoneNumberId,
          kapsoNumberType,
          kapsoWebhookId: registered.webhookId,
          kapsoWebhookSecret: registered.secret,
        })
        .where(eq(schema.clinics.id, clinic.id));
      ctx.invalidateQueries();
      return { ok: true as const, whatsappNumber, kapsoNumberType };
    },
  }),

  unbindClinicWhatsApp: defineAction({
    description: "Desvincula o número de WhatsApp de uma clínica e apaga o webhook.",
    request: z.object({
      ownerSessionToken: z.string().max(2000),
      clinicId: z.number().int().positive(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<OkResponse> {
      await requireOwnerSession(ctx, args.ownerSessionToken);
      const clinic = await loadClinic(ctx, args.clinicId);
      const settings = await loadPlatformSettings(ctx);
      await deleteKapsoWebhook(
        settings.kapsoApiToken.trim() || clinic.kapsoApiToken.trim(),
        clinic.kapsoPhoneNumberId,
        clinic.kapsoWebhookId,
      );
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.clinics)
        .set({
          kapsoApiToken: "",
          whatsappStatus: "nao_conectado",
          whatsappNumber: "",
          whatsappConnectedAt: null,
          kapsoPhoneNumberId: "",
          kapsoNumberType: "",
          kapsoWebhookId: "",
          kapsoWebhookSecret: "",
        })
        .where(eq(schema.clinics.id, clinic.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  connectWhatsApp: defineAction({
    description: "Modelo antigo encerrado: a clínica não cola mais token.",
    request: z.object({ clinicId: z.number().int().positive() }),
    response: okResponse,
    async handler(): Promise<OkResponse> {
      throw new Error(
        "Agora o número de WhatsApp da clínica é conectado pela equipe da MS. Fale com a MS para conectar o seu número.",
      );
    },
  }),

  disconnectWhatsApp: defineAction({
    description: "Desvincula o WhatsApp da clínica (somente donas).",
    request: z.object({
      ownerSessionToken: z.string().max(2000),
      clinicId: z.number().int().positive(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<OkResponse> {
      await requireOwnerSession(ctx, args.ownerSessionToken);
      const clinic = await loadClinic(ctx, args.clinicId);
      const settings = await loadPlatformSettings(ctx);
      await deleteKapsoWebhook(
        settings.kapsoApiToken.trim() || clinic.kapsoApiToken.trim(),
        clinic.kapsoPhoneNumberId,
        clinic.kapsoWebhookId,
      );
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.clinics)
        .set({
          kapsoApiToken: "",
          whatsappStatus: "nao_conectado",
          whatsappNumber: "",
          whatsappConnectedAt: null,
          kapsoPhoneNumberId: "",
          kapsoNumberType: "",
          kapsoWebhookId: "",
          kapsoWebhookSecret: "",
        })
        .where(eq(schema.clinics.id, clinic.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  setClinicStatus: defineAction({
    description: "Muda o status de uma clínica no super admin (teste, ativa ou bloqueada).",
    request: z.object({
      clinicId: z.number().int().positive(),
      status: z.enum(["trial", "ativa", "bloqueada"]),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<OkResponse> {
      const db = ctx.db<typeof schema>();
      await loadClinic(ctx, args.clinicId);
      await db
        .update(schema.clinics)
        .set({ status: args.status })
        .where(eq(schema.clinics.id, args.clinicId));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  setClinicBilling: defineAction({
    description: "Define plano, mensalidade e conta vitalícia de uma clínica no super admin.",
    request: z.object({
      clinicId: z.number().int().positive(),
      planName: z.string().trim().min(1).max(80),
      monthlyPriceCents: z.number().int().min(0).max(100000000),
      lifetime: z.boolean(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<OkResponse> {
      const db = ctx.db<typeof schema>();
      await loadClinic(ctx, args.clinicId);
      await db
        .update(schema.clinics)
        .set({
          planName: args.planName,
          monthlyPriceCents: args.monthlyPriceCents,
          lifetime: args.lifetime ? 1 : 0,
        })
        .where(eq(schema.clinics.id, args.clinicId));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  getOwners: defineAction({
    description:
      "Lista os sócios donos da MS e a divisão automática da receita das mensalidades (50% para cada um).",
    request: z.object({}),
    response: z.object({
      owners: z.array(
        z.object({
          id: z.number(),
          name: z.string(),
          sharePercent: z.number(),
          monthlyShareCents: z.number(),
        }),
      ),
      monthlyRevenueCents: z.number(),
      payingClinics: z.number(),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      let rows = await db
        .select()
        .from(schema.owners)
        .orderBy(asc(schema.owners.id));
      if (rows.length === 0) {
        // Contas dos dois donos da MS, criadas a pedido da Maria:
        // Maria e Samuel, 50% da receita para cada um.
        await db.insert(schema.owners).values([
          { name: "Maria", sharePercent: 50 },
          { name: "Samuel", sharePercent: 50 },
        ]);
        rows = await db
          .select()
          .from(schema.owners)
          .orderBy(asc(schema.owners.id));
      }
      const clinicRows = await db.select().from(schema.clinics);
      const paying = clinicRows.filter(
        (c) => c.status === "ativa" && c.lifetime !== 1,
      );
      const mrr = paying.reduce((s, c) => s + c.monthlyPriceCents, 0);
      // Divisão automática de cada mensalidade recebida: cada sócio recebe
      // a sua porcentagem; o último absorve os centavos de arredondamento
      // para as partes somarem exatamente o total recebido.
      let assigned = 0;
      const owners = rows.map((o, i) => {
        const share =
          i === rows.length - 1
            ? mrr - assigned
            : Math.round((mrr * o.sharePercent) / 100);
        assigned += share;
        return {
          id: o.id,
          name: o.name,
          sharePercent: o.sharePercent,
          monthlyShareCents: share,
        };
      });
      return {
        owners,
        monthlyRevenueCents: mrr,
        payingClinics: paying.length,
      };
    },
  }),

  setOwnerAccess: defineAction({
    description:
      "Define ou atualiza o acesso de Super Admin de um dono da MS (e-mail de login + senha), gravando somente o hash da senha.",
    request: z.object({
      owners: z
        .array(
          z.object({
            name: z.string().trim().min(1).max(80),
            email: z.string().trim().email().max(160),
            password: z.string().min(4).max(120),
          }),
        )
        .min(1)
        .max(4),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<OkResponse> {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.owners);
      for (const o of args.owners) {
        const hash = await hashPassword(o.password);
        const existing = rows.find(
          (r) => r.name.trim().toLowerCase() === o.name.trim().toLowerCase(),
        );
        if (existing) {
          await db
            .update(schema.owners)
            .set({ email: o.email, passwordHash: hash })
            .where(eq(schema.owners.id, existing.id));
        } else {
          await db.insert(schema.owners).values({
            name: o.name,
            sharePercent: 50,
            email: o.email,
            passwordHash: hash,
          });
        }
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  loginAdmin: defineAction({
    description:
      "Login do Super Admin: confere o e-mail e a senha de um dono da MS contra o hash gravado e devolve o dono que entrou.",
    request: z.object({
      email: z.string().trim().min(3).max(160),
      password: z.string().min(1).max(120),
    }),
    response: z.object({
      ok: z.literal(true),
      owner: z.object({
        id: z.number(),
        name: z.string(),
        sharePercent: z.number(),
      }),
      ownerSessionToken: z.string(),
    }),
    async handler(
      ctx,
      args,
    ): Promise<{
      ok: true;
      owner: { id: number; name: string; sharePercent: number };
      ownerSessionToken: string;
    }> {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.owners);
      const owner = rows.find(
        (r) =>
          r.email.trim() !== "" &&
          r.email.trim().toLowerCase() === args.email.trim().toLowerCase(),
      );
      if (!owner || !owner.passwordHash) {
        throw new Error("E-mail ou senha incorretos. Confira e tente de novo.");
      }
      const valid = await verifyPassword(args.password, owner.passwordHash);
      if (!valid) {
        throw new Error("E-mail ou senha incorretos. Confira e tente de novo.");
      }
      return {
        ok: true,
        owner: {
          id: owner.id,
          name: owner.name,
          sharePercent: owner.sharePercent,
        },
        ownerSessionToken: await issueOwnerSession(owner),
      };
    },
  }),

  login: defineAction({
    description:
      "Login único da MS, no mesmo formulário da página de login: confere o e-mail e a senha contra os donos da MS e contra as clínicas e devolve quem entrou (dono ou clínica).",
    request: z.object({
      email: z.string().trim().min(3).max(160),
      password: z.string().min(1).max(120),
    }),
    response: z.object({
      ok: z.literal(true),
      kind: z.enum(["dono", "clinica"]),
      clinic: z.object({ id: z.number(), name: z.string() }).nullable(),
      owner: z
        .object({
          id: z.number(),
          name: z.string(),
          sharePercent: z.number(),
        })
        .nullable(),
      ownerSessionToken: z.string(),
    }),
    async handler(
      ctx,
      args,
    ): Promise<{
      ok: true;
      kind: "dono" | "clinica";
      clinic: { id: number; name: string } | null;
      owner: { id: number; name: string; sharePercent: number } | null;
      ownerSessionToken: string;
    }> {
      const db = ctx.db<typeof schema>();
      const email = args.email.trim().toLowerCase();
      // 1) Donos da MS — mesmo e-mail + senha do acesso dos donos.
      const ownerRows = await db.select().from(schema.owners);
      const owner = ownerRows.find(
        (r) => r.email.trim() !== "" && r.email.trim().toLowerCase() === email,
      );
      if (owner && owner.passwordHash) {
        const valid = await verifyPassword(args.password, owner.passwordHash);
        if (valid) {
          return {
            ok: true,
            kind: "dono",
            clinic: null,
            owner: {
              id: owner.id,
              name: owner.name,
              sharePercent: owner.sharePercent,
            },
            ownerSessionToken: await issueOwnerSession(owner),
          };
        }
      }
      // 2) Clínicas — mesmas regras do loginClinic (bloqueio e primeira
      // entrada definindo a senha das clínicas antigas).
      const clinicRows = await db.select().from(schema.clinics);
      const clinic = clinicRows.find(
        (c) => c.email.trim() !== "" && c.email.trim().toLowerCase() === email,
      );
      if (clinic) {
        if (clinic.status === "bloqueada") {
          throw new Error(
            "Esta clínica está bloqueada no momento. Fale com a equipe da MS para regularizar o acesso.",
          );
        }
        if (clinic.passwordHash) {
          const valid = await verifyPassword(
            args.password,
            clinic.passwordHash,
          );
          if (!valid) {
            throw new Error(
              "E-mail ou senha incorretos. Confira e tente de novo.",
            );
          }
        } else {
          if (args.password.length < 6) {
            throw new Error(
              "Esta é a sua primeira entrada: crie uma senha com pelo menos 6 caracteres.",
            );
          }
          const hash = await hashPassword(args.password);
          await db
            .update(schema.clinics)
            .set({ passwordHash: hash })
            .where(eq(schema.clinics.id, clinic.id));
        }
        return {
          ok: true,
          kind: "clinica",
          clinic: { id: clinic.id, name: clinic.name },
          owner: null,
          ownerSessionToken: "",
        };
      }
      throw new Error("E-mail ou senha incorretos. Confira e tente de novo.");
    },
  }),

  deleteClinic: defineAction({
    description: "Remove uma clínica e todos os dados dela do SaaS.",
    request: z.object({ clinicId: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<OkResponse> {
      const db = ctx.db<typeof schema>();
      const clinic = await loadClinic(ctx, args.clinicId);
      const settings = await loadPlatformSettings(ctx);
      await deleteKapsoWebhook(
        settings.kapsoApiToken.trim() || clinic.kapsoApiToken.trim(),
        clinic.kapsoPhoneNumberId,
        clinic.kapsoWebhookId,
      );
      const w = eq(schema.services.clinicId, args.clinicId);
      await db.delete(schema.services).where(w);
      await db.delete(schema.clinicPlans).where(eq(schema.clinicPlans.clinicId, args.clinicId));
      await db.delete(schema.patients).where(eq(schema.patients.clinicId, args.clinicId));
      await db.delete(schema.appointments).where(eq(schema.appointments.clinicId, args.clinicId));
      await db.delete(schema.revenueEntries).where(eq(schema.revenueEntries.clinicId, args.clinicId));
      await db.delete(schema.outreach).where(eq(schema.outreach.clinicId, args.clinicId));
      await db.delete(schema.reminders).where(eq(schema.reminders.clinicId, args.clinicId));
      await db.delete(schema.clinics).where(eq(schema.clinics.id, args.clinicId));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // ------------------------------------------------- painel da clínica
  getClinicPanel: defineAction({
    description: "Carrega tudo do painel de uma clínica: serviços, planos, pacientes, agenda, faturamento, reativação e lembretes.",
    request: z.object({ clinicId: z.number().int().positive() }),
    response: z.object({
      clinic: clinicShape,
      services: z.array(
        z.object({
          id: z.number(),
          name: z.string(),
          priceCents: z.number(),
          durationMin: z.number(),
          description: z.string(),
          active: z.boolean(),
        }),
      ),
      plans: z.array(
        z.object({
          id: z.number(),
          name: z.string(),
          priceCents: z.number(),
          description: z.string(),
          active: z.boolean(),
          patientsCount: z.number(),
        }),
      ),
      patients: z.array(
        z.object({
          id: z.number(),
          name: z.string(),
          phone: z.string(),
          status: z.enum(["ativo", "inativo"]),
          lastVisit: z.string(),
          planId: z.number().nullable(),
          notes: z.string(),
        }),
      ),
      appointments: z.array(
        z.object({
          id: z.number(),
          patientId: z.number(),
          patientName: z.string(),
          serviceId: z.number().nullable(),
          serviceName: z.string(),
          startsAt: z.string(),
          status: z.enum(["agendado", "confirmado", "concluido", "cancelado", "faltou"]),
          notes: z.string(),
        }),
      ),
      revenue: z.array(
        z.object({
          id: z.number(),
          description: z.string(),
          amountCents: z.number(),
          paidOn: z.string(),
          category: z.string(),
        }),
      ),
      outreach: z.array(
        z.object({
          id: z.number(),
          patientId: z.number(),
          patientName: z.string(),
          message: z.string(),
          status: z.enum(["pendente", "enviado", "respondido", "agendado"]),
          createdAt: z.string(),
        }),
      ),
      captacao: z.array(
        z.object({
          id: z.number(),
          name: z.string(),
          phone: z.string(),
          status: z.enum(["aguardando", "contatado", "respondeu", "agendou", "nao_quer"]),
          lastContactAt: z.string().nullable(),
          createdAt: z.string(),
        }),
      ),
      reminders: z.array(
        z.object({
          id: z.number(),
          appointmentId: z.number(),
          patientName: z.string(),
          serviceName: z.string(),
          startsAt: z.string(),
          kind: z.enum(["24h", "1h"]),
          status: z.enum(["pendente", "enviado"]),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const clinic = await loadClinic(ctx, args.clinicId);
      const settings = await loadPlatformSettings(ctx);
      await ensureReminders(ctx, args.clinicId);

      const services = await db
        .select()
        .from(schema.services)
        .where(eq(schema.services.clinicId, args.clinicId))
        .orderBy(asc(schema.services.name));
      const plans = await db
        .select()
        .from(schema.clinicPlans)
        .where(eq(schema.clinicPlans.clinicId, args.clinicId))
        .orderBy(asc(schema.clinicPlans.name));
      const patients = await db
        .select()
        .from(schema.patients)
        .where(eq(schema.patients.clinicId, args.clinicId))
        .orderBy(asc(schema.patients.name));
      const appointments = await db
        .select()
        .from(schema.appointments)
        .where(eq(schema.appointments.clinicId, args.clinicId))
        .orderBy(asc(schema.appointments.startsAt));
      const revenue = await db
        .select()
        .from(schema.revenueEntries)
        .where(eq(schema.revenueEntries.clinicId, args.clinicId))
        .orderBy(desc(schema.revenueEntries.id));
      const outreachRows = await db
        .select()
        .from(schema.outreach)
        .where(eq(schema.outreach.clinicId, args.clinicId))
        .orderBy(desc(schema.outreach.id));
      const reminderRows = await db
        .select()
        .from(schema.reminders)
        .where(eq(schema.reminders.clinicId, args.clinicId))
        .orderBy(desc(schema.reminders.dueAt));

      const patientName = new Map(patients.map((p) => [p.id, p.name]));
      const serviceName = new Map(services.map((s) => [s.id, s.name]));
      const apptById = new Map(appointments.map((a) => [a.id, a]));

      return {
        clinic: toClinic(clinic, settings),
        services: services.map((s) => ({
          id: s.id,
          name: s.name,
          priceCents: s.priceCents,
          durationMin: s.durationMin,
          description: s.description,
          active: s.active === 1,
        })),
        plans: plans.map((p) => ({
          id: p.id,
          name: p.name,
          priceCents: p.priceCents,
          description: p.description,
          active: p.active === 1,
          patientsCount: patients.filter((pt) => pt.planId === p.id).length,
        })),
        patients: patients.map((p) => ({
          id: p.id,
          name: p.name,
          phone: p.phone,
          status: p.status,
          lastVisit: p.lastVisit,
          planId: p.planId,
          notes: p.notes,
        })),
        appointments: appointments.map((a) => ({
          id: a.id,
          patientId: a.patientId,
          patientName: patientName.get(a.patientId) ?? "Paciente removido",
          serviceId: a.serviceId,
          serviceName:
            a.serviceId != null ? (serviceName.get(a.serviceId) ?? "") : "",
          startsAt: a.startsAt.toISOString(),
          status: a.status,
          notes: a.notes,
        })),
        revenue: revenue.map((r) => ({
          id: r.id,
          description: r.description,
          amountCents: r.amountCents,
          paidOn: r.paidOn,
          category: r.category,
        })),
        outreach: outreachRows.map((o) => ({
          id: o.id,
          patientId: o.patientId,
          patientName: patientName.get(o.patientId) ?? "Paciente removido",
          message: o.message,
          status: o.status,
          createdAt: o.createdAt.toISOString(),
        })),
        captacao: [],
        reminders: reminderRows.map((r) => {
          const appt = apptById.get(r.appointmentId);
          return {
            id: r.id,
            appointmentId: r.appointmentId,
            patientName: appt
              ? (patientName.get(appt.patientId) ?? "Paciente removido")
              : "Paciente removido",
            serviceName:
              appt?.serviceId != null
                ? (serviceName.get(appt.serviceId) ?? "")
                : "",
            startsAt: appt ? appt.startsAt.toISOString() : "",
            kind: r.kind,
            status: r.status,
          };
        }),
      };
    },
  }),

  // ---------------------------------------------------------- serviços
  saveService: defineAction({
    description: "Cria ou edita um serviço da clínica com preço e duração.",
    request: z.object({
      clinicId: z.number().int().positive(),
      id: z.number().int().positive().optional(),
      name: z.string().trim().min(1).max(120),
      priceCents: z.number().int().min(0).max(100000000),
      durationMin: z.number().int().min(5).max(1440).default(30),
      description: z.string().trim().max(500).default(""),
      active: z.boolean().default(true),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await loadClinic(ctx, args.clinicId);
      if (args.id) {
        await loadServiceInClinic(ctx, args.clinicId, args.id);
        await db
          .update(schema.services)
          .set({
            name: args.name,
            priceCents: args.priceCents,
            durationMin: args.durationMin,
            description: args.description,
            active: args.active ? 1 : 0,
          })
          .where(
            and(
              eq(schema.services.id, args.id),
              eq(schema.services.clinicId, args.clinicId),
            ),
          );
        ctx.invalidateQueries();
        return { id: args.id };
      }
      const result = await db
        .insert(schema.services)
        .values({
          clinicId: args.clinicId,
          name: args.name,
          priceCents: args.priceCents,
          durationMin: args.durationMin,
          description: args.description,
          active: args.active ? 1 : 0,
        })
        .returning({ id: schema.services.id });
      const inserted = result[0];
      if (!inserted) throw new Error("Não foi possível salvar o serviço.");
      ctx.invalidateQueries();
      return { id: inserted.id };
    },
  }),

  deleteService: defineAction({
    description: "Remove um serviço da clínica.",
    request: z.object({
      clinicId: z.number().int().positive(),
      id: z.number().int().positive(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<OkResponse> {
      const db = ctx.db<typeof schema>();
      await db
        .delete(schema.services)
        .where(
          and(
            eq(schema.services.id, args.id),
            eq(schema.services.clinicId, args.clinicId),
          ),
        );
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // ------------------------------------------------------------ planos
  savePlan: defineAction({
    description: "Cria ou edita um plano oferecido pela clínica.",
    request: z.object({
      clinicId: z.number().int().positive(),
      id: z.number().int().positive().optional(),
      name: z.string().trim().min(1).max(120),
      priceCents: z.number().int().min(0).max(100000000),
      description: z.string().trim().max(500).default(""),
      active: z.boolean().default(true),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await loadClinic(ctx, args.clinicId);
      if (args.id) {
        await loadPlanInClinic(ctx, args.clinicId, args.id);
        await db
          .update(schema.clinicPlans)
          .set({
            name: args.name,
            priceCents: args.priceCents,
            description: args.description,
            active: args.active ? 1 : 0,
          })
          .where(
            and(
              eq(schema.clinicPlans.id, args.id),
              eq(schema.clinicPlans.clinicId, args.clinicId),
            ),
          );
        ctx.invalidateQueries();
        return { id: args.id };
      }
      const result = await db
        .insert(schema.clinicPlans)
        .values({
          clinicId: args.clinicId,
          name: args.name,
          priceCents: args.priceCents,
          description: args.description,
          active: args.active ? 1 : 0,
        })
        .returning({ id: schema.clinicPlans.id });
      const inserted = result[0];
      if (!inserted) throw new Error("Não foi possível salvar o plano.");
      ctx.invalidateQueries();
      return { id: inserted.id };
    },
  }),

  deletePlan: defineAction({
    description: "Remove um plano da clínica e desvincula os pacientes dele.",
    request: z.object({
      clinicId: z.number().int().positive(),
      id: z.number().int().positive(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<OkResponse> {
      const db = ctx.db<typeof schema>();
      await loadPlanInClinic(ctx, args.clinicId, args.id);
      await db
        .update(schema.patients)
        .set({ planId: null })
        .where(
          and(
            eq(schema.patients.planId, args.id),
            eq(schema.patients.clinicId, args.clinicId),
          ),
        );
      await db
        .delete(schema.clinicPlans)
        .where(
          and(
            eq(schema.clinicPlans.id, args.id),
            eq(schema.clinicPlans.clinicId, args.clinicId),
          ),
        );
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // ---------------------------------------------------------- pacientes
  savePatient: defineAction({
    description: "Cadastra ou edita um paciente (cliente) da clínica.",
    request: z.object({
      clinicId: z.number().int().positive(),
      id: z.number().int().positive().optional(),
      name: z.string().trim().min(1).max(120),
      phone: z.string().trim().max(40).default(""),
      status: z.enum(["ativo", "inativo"]).default("ativo"),
      lastVisit: z.string().trim().max(10).default(""),
      planId: z.number().int().positive().nullable().default(null),
      notes: z.string().trim().max(500).default(""),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await loadClinic(ctx, args.clinicId);
      // O plano vinculado precisa ser desta clínica — nunca de outra.
      if (args.planId != null) {
        await loadPlanInClinic(ctx, args.clinicId, args.planId);
      }
      const values = {
        name: args.name,
        phone: args.phone,
        status: args.status,
        lastVisit: args.lastVisit,
        planId: args.planId,
        notes: args.notes,
      };
      if (args.id) {
        await loadPatientInClinic(ctx, args.clinicId, args.id);
        await db
          .update(schema.patients)
          .set(values)
          .where(
            and(
              eq(schema.patients.id, args.id),
              eq(schema.patients.clinicId, args.clinicId),
            ),
          );
        ctx.invalidateQueries();
        return { id: args.id };
      }
      const result = await db
        .insert(schema.patients)
        .values({ clinicId: args.clinicId, ...values })
        .returning({ id: schema.patients.id });
      const inserted = result[0];
      if (!inserted) throw new Error("Não foi possível salvar o paciente.");
      ctx.invalidateQueries();
      return { id: inserted.id };
    },
  }),

  deletePatient: defineAction({
    description: "Remove um paciente da clínica.",
    request: z.object({
      clinicId: z.number().int().positive(),
      id: z.number().int().positive(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<OkResponse> {
      const db = ctx.db<typeof schema>();
      await db
        .delete(schema.patients)
        .where(
          and(
            eq(schema.patients.id, args.id),
            eq(schema.patients.clinicId, args.clinicId),
          ),
        );
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // ------------------------------------------------------ agendamentos
  saveAppointment: defineAction({
    description: "Agenda ou edita uma consulta de um paciente.",
    request: z.object({
      clinicId: z.number().int().positive(),
      id: z.number().int().positive().optional(),
      patientId: z.number().int().positive(),
      serviceId: z.number().int().positive().nullable().default(null),
      startsAt: z.string().min(1).max(40),
      status: z
        .enum(["agendado", "confirmado", "concluido", "cancelado", "faltou"])
        .default("agendado"),
      notes: z.string().trim().max(500).default(""),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await loadClinic(ctx, args.clinicId);
      // Paciente e serviço da consulta precisam ser desta clínica.
      await loadPatientInClinic(ctx, args.clinicId, args.patientId);
      if (args.serviceId != null) {
        await loadServiceInClinic(ctx, args.clinicId, args.serviceId);
      }
      const when = new Date(args.startsAt);
      if (Number.isNaN(when.getTime())) {
        throw new Error("Data e hora da consulta inválidas.");
      }
      const values = {
        patientId: args.patientId,
        serviceId: args.serviceId,
        startsAt: when,
        status: args.status,
        notes: args.notes,
      };
      if (args.id) {
        await loadAppointmentInClinic(ctx, args.clinicId, args.id);
        await db
          .update(schema.appointments)
          .set(values)
          .where(
            and(
              eq(schema.appointments.id, args.id),
              eq(schema.appointments.clinicId, args.clinicId),
            ),
          );
        ctx.invalidateQueries();
        return { id: args.id };
      }
      const result = await db
        .insert(schema.appointments)
        .values({ clinicId: args.clinicId, ...values })
        .returning({ id: schema.appointments.id });
      const inserted = result[0];
      if (!inserted) throw new Error("Não foi possível salvar a consulta.");
      ctx.invalidateQueries();
      return { id: inserted.id };
    },
  }),

  setAppointmentStatus: defineAction({
    description: "Muda o status de uma consulta (confirmada, concluída, cancelada, faltou).",
    request: z.object({
      clinicId: z.number().int().positive(),
      id: z.number().int().positive(),
      status: z.enum(["agendado", "confirmado", "concluido", "cancelado", "faltou"]),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<OkResponse> {
      const db = ctx.db<typeof schema>();
      const appt = await loadAppointmentInClinic(ctx, args.clinicId, args.id);
      await db
        .update(schema.appointments)
        .set({ status: args.status })
        .where(
          and(
            eq(schema.appointments.id, args.id),
            eq(schema.appointments.clinicId, args.clinicId),
          ),
        );
      // Consulta concluída marca o paciente (desta clínica) como ativo.
      if (args.status === "concluido") {
        const day = appt.startsAt.toISOString().slice(0, 10);
        await db
          .update(schema.patients)
          .set({ status: "ativo", lastVisit: day })
          .where(
            and(
              eq(schema.patients.id, appt.patientId),
              eq(schema.patients.clinicId, args.clinicId),
            ),
          );
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteAppointment: defineAction({
    description: "Remove uma consulta da agenda.",
    request: z.object({
      clinicId: z.number().int().positive(),
      id: z.number().int().positive(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<OkResponse> {
      const db = ctx.db<typeof schema>();
      await loadAppointmentInClinic(ctx, args.clinicId, args.id);
      await db
        .delete(schema.reminders)
        .where(
          and(
            eq(schema.reminders.appointmentId, args.id),
            eq(schema.reminders.clinicId, args.clinicId),
          ),
        );
      await db
        .delete(schema.appointments)
        .where(
          and(
            eq(schema.appointments.id, args.id),
            eq(schema.appointments.clinicId, args.clinicId),
          ),
        );
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // ------------------------------------------------------- faturamento
  addRevenue: defineAction({
    description: "Lança um recebimento no faturamento da clínica.",
    request: z.object({
      clinicId: z.number().int().positive(),
      description: z.string().trim().min(1).max(200),
      amountCents: z.number().int().min(1).max(100000000),
      paidOn: z.string().trim().min(10).max(10),
      category: z.string().trim().max(60).default(""),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await loadClinic(ctx, args.clinicId);
      const result = await db
        .insert(schema.revenueEntries)
        .values({
          clinicId: args.clinicId,
          description: args.description,
          amountCents: args.amountCents,
          paidOn: args.paidOn,
          category: args.category,
        })
        .returning({ id: schema.revenueEntries.id });
      const inserted = result[0];
      if (!inserted) throw new Error("Não foi possível lançar o recebimento.");
      ctx.invalidateQueries();
      return { id: inserted.id };
    },
  }),

  deleteRevenue: defineAction({
    description: "Remove um lançamento do faturamento.",
    request: z.object({
      clinicId: z.number().int().positive(),
      id: z.number().int().positive(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<OkResponse> {
      const db = ctx.db<typeof schema>();
      await db
        .delete(schema.revenueEntries)
        .where(
          and(
            eq(schema.revenueEntries.id, args.id),
            eq(schema.revenueEntries.clinicId, args.clinicId),
          ),
        );
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // -------------------------------------------------------- reativação
  draftOutreach: defineAction({
    description: "O agente escreve a mensagem de retorno para um paciente inativo, usando só os dados da clínica.",
    request: z.object({
      clinicId: z.number().int().positive(),
      patientId: z.number().int().positive(),
    }),
    response: z.object({ message: z.string() }),
    async handler(ctx, args) {
      const clinic = await loadClinic(ctx, args.clinicId);
      const patient = await loadPatientInClinic(ctx, args.clinicId, args.patientId);
      const firstName = patient.name.split(" ")[0] ?? patient.name;
      const result = await ctx.inference.complete(
        `Escreva uma mensagem curta de WhatsApp da clínica "${clinic.name}" para o paciente ${patient.name} (chame de ${firstName}), que está sem visitar a clínica${patient.lastVisit ? ` desde ${patient.lastVisit}` : ""}. Convide para um retorno/avaliação e ofereça ajuda para marcar um horário. Tom acolhedor, no máximo 4 linhas, sem inventar preços, promoções ou serviços que não estejam nas regras. Nome da atendente: ${clinic.attendantName}. Regras da clínica: ${clinic.rules || "nenhuma regra extra"}.`,
        { schema: z.object({ message: z.string().min(1).max(1200) }) },
      );
      return { message: result.message };
    },
  }),

  saveOutreach: defineAction({
    description: "Registra uma mensagem de reativação na fila de contato do paciente inativo.",
    request: z.object({
      clinicId: z.number().int().positive(),
      patientId: z.number().int().positive(),
      message: z.string().trim().min(1).max(2000),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await loadClinic(ctx, args.clinicId);
      await loadPatientInClinic(ctx, args.clinicId, args.patientId);
      const result = await db
        .insert(schema.outreach)
        .values({
          clinicId: args.clinicId,
          patientId: args.patientId,
          message: args.message,
        })
        .returning({ id: schema.outreach.id });
      const inserted = result[0];
      if (!inserted) throw new Error("Não foi possível registrar o contato.");
      ctx.invalidateQueries();
      return { id: inserted.id };
    },
  }),

  setOutreachStatus: defineAction({
    description: "Atualiza o andamento de um contato de reativação (enviado, respondido, agendado).",
    request: z.object({
      clinicId: z.number().int().positive(),
      id: z.number().int().positive(),
      status: z.enum(["pendente", "enviado", "respondido", "agendado"]),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<OkResponse> {
      const db = ctx.db<typeof schema>();
      const row = await loadOutreachInClinic(ctx, args.clinicId, args.id);
      await db
        .update(schema.outreach)
        .set({ status: args.status })
        .where(
          and(
            eq(schema.outreach.id, args.id),
            eq(schema.outreach.clinicId, args.clinicId),
          ),
        );
      if (args.status === "agendado") {
        await db
          .update(schema.patients)
          .set({ status: "ativo" })
          .where(
            and(
              eq(schema.patients.id, row.patientId),
              eq(schema.patients.clinicId, args.clinicId),
            ),
          );
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),


  importCaptacaoContacts: defineAction({
    description: "Importa contatos de captação (nome + WhatsApp) colados em lista.",
    request: z.object({ clinicId: z.number().int().positive(), text: z.string().min(1).max(20000) }),
    response: z.object({ added: z.number(), skipped: z.number(), invalid: z.array(z.string()) }),
    async handler() { return { added: 0, skipped: 0, invalid: [] }; },
  }),

  addCaptacaoContact: defineAction({
    description: "Adiciona um contato de captação.",
    request: z.object({ clinicId: z.number().int().positive(), name: z.string().min(1).max(120), phone: z.string().min(8).max(30) }),
    response: z.object({ id: z.number() }),
    async handler() { return { id: 0 }; },
  }),

  setCaptacaoConfig: defineAction({
    description: "Ativa/pausa as chamadas de captação e define o limite por dia.",
    request: z.object({ clinicId: z.number().int().positive(), ativa: z.boolean().optional(), limiteDia: z.number().int().min(1).max(200).optional() }),
    response: z.object({ ok: z.boolean(), ativa: z.boolean(), limiteDia: z.number() }),
    async handler() { return { ok: true, ativa: false, limiteDia: 20 }; },
  }),

  setCaptacaoStatus: defineAction({
    description: "Atualiza o status de um contato de captação.",
    request: z.object({ clinicId: z.number().int().positive(), id: z.number().int().positive(), status: z.enum(["aguardando", "contatado", "respondeu", "agendou", "nao_quer"]) }),
    response: okResponse,
    async handler(): Promise<OkResponse> { return { ok: true }; },
  }),

  deleteCaptacaoContact: defineAction({
    description: "Exclui um contato de captação.",
    request: z.object({ clinicId: z.number().int().positive(), id: z.number().int().positive() }),
    response: okResponse,
    async handler(): Promise<OkResponse> { return { ok: true }; },
  }),

  runCaptacao: defineAction({
    description: "Inicia as chamadas de captação respeitando limite diário e horário comercial.",
    request: z.object({ clinicId: z.number().int().positive(), simulate: z.boolean().optional() }),
    response: z.object({
      sent: z.number().optional(),
      reason: z.string().optional(),
      detail: z.string().optional(),
      simulate: z.boolean().optional(),
      wouldSend: z.number().optional(),
      limiteDia: z.number().optional(),
      sentToday: z.number().optional(),
    }),
    async handler() { return { sent: 0 }; },
  }),

  // --------------------------------------------------------- lembretes
  markReminderSent: defineAction({
    description: "Marca um lembrete de consulta (24h ou 1h) como enviado.",
    request: z.object({
      clinicId: z.number().int().positive(),
      id: z.number().int().positive(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<OkResponse> {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.reminders)
        .set({ status: "enviado" })
        .where(
          and(
            eq(schema.reminders.id, args.id),
            eq(schema.reminders.clinicId, args.clinicId),
          ),
        );
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // ------------------------------------------------- site oficial -> IA
  importFromWebsite: defineAction({
    description: "Manda um agente ler o site oficial da clínica e extrair as informações para o painel.",
    request: z.object({ clinicId: z.number().int().positive() }),
    response: z.object({ started: z.boolean(), detail: z.string() }),
    async handler(ctx, args) {
      const clinic = await loadClinic(ctx, args.clinicId);
      if (!clinic.websiteUrl.trim()) {
        throw new Error(
          "Informe o site oficial da clínica nas configurações antes de importar.",
        );
      }
      const res = await ctx.agent.spawnTask(
        `Leia o site oficial da clínica "${clinic.name}" no endereço ${clinic.websiteUrl} (abra a página inicial e, se houver, as páginas de serviços, sobre e contato do mesmo site). Extraia SOMENTE o que estiver escrito no site: especialidades, serviços oferecidos, endereço, telefones, horários publicados, convênios/planos aceitos e qualquer informação útil para uma atendente responder pacientes. Não invente preços nem informações que não estejam no site. Ao terminar, salve o resultado chamando a ação applyWebsiteImport do artefato ms-sistema-completo (artifact.invoke_action, slug "ms-sistema-completo") com os argumentos {"clinicId": ${clinic.id}, "knowledge": "<texto organizado com tudo que foi extraído, em português, em tópicos curtos>"}. Se o site não puder ser lido, chame applyWebsiteImport com um texto explicando que o site não pôde ser lido.`,
        {
          expectsAction: "applyWebsiteImport",
          dedupeKey: `ms-website-import-${clinic.id}`,
        },
      );
      if (!res.ok) {
        return {
          started: false,
          detail: "Não foi possível iniciar a leitura do site agora. Tente de novo em instantes.",
        };
      }
      ctx.invalidateQueries();
      return {
        started: true,
        detail:
          "A leitura do site começou. As informações extraídas aparecem nas configurações da clínica em alguns instantes.",
      };
    },
  }),

  applyWebsiteImport: defineAction({
    description: "Recebe as informações extraídas do site oficial e grava no conhecimento da clínica.",
    request: z.object({
      clinicId: z.number().int().positive(),
      knowledge: z.string().min(1).max(8000),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<OkResponse> {
      const db = ctx.db<typeof schema>();
      await loadClinic(ctx, args.clinicId);
      await db
        .update(schema.clinics)
        .set({ knowledge: args.knowledge })
        .where(eq(schema.clinics.id, args.clinicId));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // ------------------------------------------------------------ agente
  testAgent: defineAction({
    description: "Testa o agente de atendimento: responde como a atendente da clínica, usando só os dados gravados no painel.",
    request: z.object({
      clinicId: z.number().int().positive(),
      message: z.string().trim().min(1).max(1000),
      history: z
        .array(
          z.object({
            role: z.enum(["patient", "agent"]),
            text: z.string().max(1000),
          }),
        )
        .max(20)
        .default([]),
    }),
    response: z.object({ reply: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const clinic = await loadClinic(ctx, args.clinicId);
      const services = await db
        .select()
        .from(schema.services)
        .where(eq(schema.services.clinicId, args.clinicId));
      const plans = await db
        .select()
        .from(schema.clinicPlans)
        .where(eq(schema.clinicPlans.clinicId, args.clinicId));
      const activeServices = services.filter((s) => s.active === 1);
      const activePlans = plans.filter((p) => p.active === 1);
      const servicesText =
        activeServices.length > 0
          ? activeServices
              .map(
                (s) =>
                  `- ${s.name}: ${brl(s.priceCents)} (duração ${s.durationMin} min)${s.description ? ` — ${s.description}` : ""}`,
              )
              .join("\n")
          : "Nenhum serviço cadastrado.";
      const plansText =
        activePlans.length > 0
          ? activePlans
              .map(
                (p) =>
                  `- ${p.name}: ${brl(p.priceCents)}${p.description ? ` — ${p.description}` : ""}`,
              )
              .join("\n")
          : "Nenhum plano cadastrado.";
      const historyText = args.history
        .map((h) => `${h.role === "patient" ? "Paciente" : clinic.attendantName}: ${h.text}`)
        .join("\n");
      const result = await ctx.inference.complete(
        `Conversa até aqui:\n${historyText || "(início da conversa)"}\n\nNova mensagem do paciente: ${args.message}\n\nResponda como ${clinic.attendantName}, a atendente da clínica.`,
        {
          system: `Você é ${clinic.attendantName}, a atendente virtual da clínica "${clinic.name}"${clinic.specialty ? ` (${clinic.specialty})` : ""}${clinic.city ? `, em ${clinic.city}` : ""}, atendendo um paciente no WhatsApp.

REGRAS INEGOCIÁVEIS:
- Use SOMENTE as informações abaixo. Nunca invente preços, horários, serviços, planos, endereços ou condições que não estejam aqui.
- Se o paciente perguntar algo que não está nas informações, diga com educação que vai confirmar com a equipe da clínica e que retornam em seguida — não chute.
- Cumpra sempre as regras definidas pelo dono da clínica.
- Para agendar, ofereça ajuda e peça nome e preferência de dia/horário dentro do horário de funcionamento.
- Seja acolhedora, breve e clara, em português do Brasil.

HORÁRIO DE FUNCIONAMENTO: ${formatHours(clinic.hoursJson)}

SERVIÇOS E PREÇOS:
${servicesText}

PLANOS DA CLÍNICA:
${plansText}

INFORMAÇÕES DA CLÍNICA (site oficial e painel):
${clinic.knowledge || "Nenhuma informação adicional cadastrada."}

REGRAS DEFINIDAS PELO DONO DA CLÍNICA:
${clinic.rules || "Nenhuma regra adicional cadastrada."}

CONTATO DA CLÍNICA: telefone/WhatsApp ${clinic.phone || "não informado"}, e-mail ${clinic.email || "não informado"}.`,
          schema: z.object({ reply: z.string().min(1).max(1500) }),
        },
      );
      return { reply: result.reply };
    },
  }),
} satisfies ActionsModule;
