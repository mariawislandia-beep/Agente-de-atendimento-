// Drizzle schema for the MS SaaS.
//
// Multi-tenant by clinic: every operational row carries clinic_id.
// Clinics are the tenants Maria (the SaaS owner) manages in the Super Admin;
// each clinic's owner configures services, prices, plans, hours and agent
// rules in the clinic panel, and the attendant agent answers only from
// those stored rows.

import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const clinics = sqliteTable("clinics", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  ownerName: text("owner_name").notNull().default(""),
  email: text("email").notNull().default(""),
  phone: text("phone").notNull().default(""),
  specialty: text("specialty").notNull().default(""),
  city: text("city").notNull().default(""),
  websiteUrl: text("website_url").notNull().default(""),
  // trial = em teste, ativa = assinante, bloqueada = acesso cortado
  status: text("status", { enum: ["trial", "ativa", "bloqueada"] })
    .notNull()
    .default("trial"),
  planName: text("plan_name").notNull().default("MS Mensal"),
  monthlyPriceCents: integer("monthly_price_cents").notNull().default(49990),
  lifetime: integer("lifetime").notNull().default(0),
  // Cobrança Stripe: a dona cola a chave secreta uma vez no painel e o
  // sistema registra produto, preço e webhook (ver api/actions.js na
  // Vercel). A clínica guarda o estado da assinatura dela.
  stripeStatus: text("stripe_status").notNull().default("a_conectar"),
  stripeCustomerId: text("stripe_customer_id"),
  stripeSubscriptionId: text("stripe_subscription_id"),
  // 1 = assinatura em modo real, 0 = modo teste, null = nenhuma.
  stripeLivemode: integer("stripe_livemode"),
  // Senha de acesso da clínica ao painel — só o HASH PBKDF2 fica gravado,
  // nunca a senha em texto. Clínicas antigas sem hash definem a senha no
  // primeiro login (ver loginClinic).
  passwordHash: text("password_hash").notNull().default(""),
  attendantName: text("attendant_name").notNull().default("Maria"),
  // Free-text knowledge extracted from the clinic's official website.
  knowledge: text("knowledge").notNull().default(""),
  // Rules the owner defines; the agent must always follow them.
  rules: text("rules").notNull().default(""),
  // JSON: [{day, open, close, closed}] for the 7 weekdays.
  hoursJson: text("hours_json").notNull().default("[]"),
  // Conexão WhatsApp via conta Kapso única da MS: a clínica guarda só o
  // vínculo do número. kapso_api_token é legado do modelo antigo e fica
  // vazio; a chave da plataforma vive em platform_settings.
  kapsoApiToken: text("kapso_api_token").notNull().default(""),
  kapsoPhoneNumberId: text("kapso_phone_number_id").notNull().default(""),
  kapsoNumberType: text("kapso_number_type").notNull().default(""),
  kapsoWebhookId: text("kapso_webhook_id").notNull().default(""),
  kapsoWebhookSecret: text("kapso_webhook_secret").notNull().default(""),
  whatsappStatus: text("whatsapp_status", {
    enum: ["nao_conectado", "conectado"],
  })
    .notNull()
    .default("nao_conectado"),
  whatsappNumber: text("whatsapp_number").notNull().default(""),
  whatsappConnectedAt: integer("whatsapp_connected_at", {
    mode: "timestamp_ms",
  }),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Configurações da plataforma MS: valor mensal padrão, chave única da
// conta Kapso da Maria e cobrança Stripe (chave secreta, produto, preço
// e webhook registrados automaticamente). Nenhuma chave é devolvida
// inteira ao frontend.
export const platformSettings = sqliteTable("platform_settings", {
  id: integer("id").primaryKey(),
  monthlyPriceCents: integer("monthly_price_cents").notNull().default(49990),
  kapsoApiToken: text("kapso_api_token").notNull().default(""),
  kapsoTokenUpdatedAt: integer("kapso_token_updated_at", {
    mode: "timestamp_ms",
  }),
  stripeSecretKey: text("stripe_secret_key").notNull().default(""),
  stripeKeyUpdatedAt: integer("stripe_key_updated_at", {
    mode: "timestamp_ms",
  }),
  stripeAccountId: text("stripe_account_id").notNull().default(""),
  stripeProductId: text("stripe_product_id").notNull().default(""),
  stripePriceId: text("stripe_price_id").notNull().default(""),
  stripePriceCents: integer("stripe_price_cents"),
  stripeWebhookId: text("stripe_webhook_id").notNull().default(""),
  stripeWebhookSecret: text("stripe_webhook_secret").notNull().default(""),
  // JSON: ids de eventos do webhook já processados (idempotência).
  stripeProcessedEventIds: text("stripe_processed_event_ids")
    .notNull()
    .default("[]"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Sócios donos da MS (o SaaS em si, não as clínicas). A receita das
// mensalidades das clínicas é dividida automaticamente entre eles pela
// porcentagem de cada um (share_percent).
export const owners = sqliteTable("owners", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  sharePercent: integer("share_percent").notNull().default(50),
  // Acesso próprio de Super Admin (separado do SaaS das clínicas):
  // e-mail de login + HASH da senha. A senha em si nunca é gravada.
  email: text("email").notNull().default(""),
  passwordHash: text("password_hash").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const services = sqliteTable("services", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  clinicId: integer("clinic_id").notNull(),
  name: text("name").notNull(),
  priceCents: integer("price_cents").notNull().default(0),
  durationMin: integer("duration_min").notNull().default(30),
  description: text("description").notNull().default(""),
  active: integer("active").notNull().default(1),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const clinicPlans = sqliteTable("clinic_plans", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  clinicId: integer("clinic_id").notNull(),
  name: text("name").notNull(),
  priceCents: integer("price_cents").notNull().default(0),
  description: text("description").notNull().default(""),
  active: integer("active").notNull().default(1),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const patients = sqliteTable("patients", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  clinicId: integer("clinic_id").notNull(),
  name: text("name").notNull(),
  phone: text("phone").notNull().default(""),
  status: text("status", { enum: ["ativo", "inativo"] })
    .notNull()
    .default("ativo"),
  // YYYY-MM-DD of the last visit, as typed by the clinic.
  lastVisit: text("last_visit").notNull().default(""),
  planId: integer("plan_id"),
  notes: text("notes").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const appointments = sqliteTable("appointments", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  clinicId: integer("clinic_id").notNull(),
  patientId: integer("patient_id").notNull(),
  serviceId: integer("service_id"),
  startsAt: integer("starts_at", { mode: "timestamp_ms" }).notNull(),
  status: text("status", {
    enum: ["agendado", "confirmado", "concluido", "cancelado", "faltou"],
  })
    .notNull()
    .default("agendado"),
  notes: text("notes").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const revenueEntries = sqliteTable("revenue_entries", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  clinicId: integer("clinic_id").notNull(),
  description: text("description").notNull(),
  amountCents: integer("amount_cents").notNull().default(0),
  // YYYY-MM-DD the payment was received.
  paidOn: text("paid_on").notNull().default(""),
  category: text("category").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const outreach = sqliteTable("outreach", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  clinicId: integer("clinic_id").notNull(),
  patientId: integer("patient_id").notNull(),
  message: text("message").notNull(),
  status: text("status", {
    enum: ["pendente", "enviado", "respondido", "agendado"],
  })
    .notNull()
    .default("pendente"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const reminders = sqliteTable("reminders", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  clinicId: integer("clinic_id").notNull(),
  appointmentId: integer("appointment_id").notNull(),
  kind: text("kind", { enum: ["24h", "1h"] }).notNull(),
  dueAt: integer("due_at", { mode: "timestamp_ms" }).notNull(),
  status: text("status", { enum: ["pendente", "enviado"] })
    .notNull()
    .default("pendente"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
