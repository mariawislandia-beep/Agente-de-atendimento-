import {
useEffect, useRef,
useState,
type FormEvent,
type ReactNode
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
ArrowRight,
BellRing,
Bot,
Building2,
CalendarClock,
CalendarPlus,
Check,
ChevronRight,
CircleUserRound,
Clock3,
Crown,
ExternalLink,
Eye,
EyeOff,
Globe,
KeyRound,
LayoutDashboard,
LifeBuoy,
Lock,
LogOut,
Menu,
MessageCircle,
MessageCircleHeart,
Pencil,
Phone,
PiggyBank,
Plus,
RefreshCw,
Send,
Settings2,
ShieldCheck,
Sparkles,
Trash2,
Unlock,
UserRoundPlus,
Users,
Wallet,
X,
} from "lucide-react";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import { api, type ApiResponse } from "./api";
import type { Actions } from "../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();

type ClinicListItem = ApiResponse<typeof api, "listClinics">["clinics"][number];
type Panel = ApiResponse<typeof api, "getClinicPanel">;
type PanelPatient = Panel["patients"][number];
type PanelService = Panel["services"][number];
type PanelPlan = Panel["plans"][number];
type PanelAppointment = Panel["appointments"][number];

/* ------------------------------------------------------------ helpers */

function brl(cents: number): string {
  return (cents / 100).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
}

function centsToInput(cents: number): string {
  return (cents / 100).toFixed(2).replace(".", ",");
}

function inputToCents(raw: string): number {
  const clean = raw.replace(/[^\d.,]/g, "");
  if (!clean) return 0;
  const num = clean.includes(",")
    ? parseFloat(clean.replace(/\./g, "").replace(",", "."))
    : parseFloat(clean);
  return Number.isNaN(num) ? 0 : Math.round(num * 100);
}

function todayStr(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const DEFAULT_MONTHLY_PRICE_CENTS = 49990;

function useMonthlyPriceCents(): number {
  const config = useQuery({
    queryKey: ["public-config"],
    queryFn: () => api.getPublicConfig({}),
    staleTime: 60_000,
  });
  return config.data?.monthlyPriceCents ?? DEFAULT_MONTHLY_PRICE_CENTS;
}

type PlanOption = { months: number; monthlyPriceCents: number; commitment: boolean };
const DEFAULT_PLANS: PlanOption[] = [
  { months: 1, monthlyPriceCents: DEFAULT_MONTHLY_PRICE_CENTS, commitment: false },
  { months: 3, monthlyPriceCents: 47499, commitment: true },
  { months: 6, monthlyPriceCents: 44999, commitment: true },
  { months: 12, monthlyPriceCents: 42499, commitment: true },
];
function usePlans(): PlanOption[] {
  const config = useQuery({
    queryKey: ["public-config"],
    queryFn: () => api.getPublicConfig({}),
    staleTime: 60_000,
  });
  return config.data?.plans ?? DEFAULT_PLANS;
}
function planLabel(months: number): string {
  if (months === 1) return "Mensal";
  if (months === 12) return "1 ano";
  return `${months} meses`;
}

function fmtDateBR(isoDate: string): string {
  if (!isoDate) return "—";
  const [y, m, d] = isoDate.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
}

function fmtDateTime(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function toLocalInput(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function defaultLocalInput(): string {
  const d = new Date(Date.now() + 24 * 60 * 60 * 1000);
  d.setMinutes(0, 0, 0);
  return toLocalInput(d.toISOString());
}

const inputCls =
  "w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-base text-[var(--text)] outline-none focus:border-[var(--accent)] focus:ring-2 focus:ring-[#7c3aed]/50";
const labelCls =
  "block text-sm font-semibold text-[var(--text)] mb-1";
const btnPrimary =
  "ms-purple-gradient inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 font-bold text-white shadow-[0_12px_28px_-12px_rgba(124,58,237,0.85)] transition hover:brightness-110 disabled:opacity-50";
const btnGhost =
  "inline-flex items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 font-semibold text-[var(--text)] transition hover:border-[var(--accent)] disabled:opacity-50";
const btnDanger =
  "inline-flex items-center justify-center gap-2 rounded-xl bg-[#b91c1c] px-3 py-2 font-semibold text-white transition hover:brightness-110 disabled:opacity-50";

// Mensagem mostrada quando o servidor da MS não responde — por exemplo na
// cópia só de vitrine publicada na Vercel, que é estática e não tem o
// servidor de ações: lá o POST ./actions volta 405 e NENHUM login funciona.
// Sem esta tradução o SDK exibe o fallback genérico em inglês
// ("Something went wrong. Please try again."), que não explica nada.
const SEM_SERVIDOR_MSG =
  "Não foi possível falar com o servidor da MS, então o login não funcionou. Se você abriu a MS pelo endereço público da Vercel (só a vitrine, sem servidor), entre pelo endereço oficial da MS que a equipe te passou — é lá que o login funciona.";

const SDK_FALLBACK_MSGS = new Set([
  "Something went wrong. Please try again.",
  "The app is busy right now. Please try again in a moment.",
  "The app could not confirm the result. Reload to check your changes before trying again.",
  "This isn't available while the app is shared.",
]);

// Erros que a própria ação lançou (senha incorreta, clínica bloqueada etc.)
// já vêm em português do servidor e passam direto; só os fallbacks de
// transporte do SDK viram a explicação de conexão acima.
function friendlyAuthError(e: unknown, fallback: string): string {
  if (e instanceof Error) {
    return SDK_FALLBACK_MSGS.has(e.message) ? SEM_SERVIDOR_MSG : e.message;
  }
  return fallback;
}

function Field({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <label className="block">
      <span className={labelCls}>{label}</span>
      {children}
    </label>
  );
}

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, { text: string; cls: string }> = {
    trial: { text: "Em teste", cls: "bg-amber-950/70 text-amber-200 ring-1 ring-amber-500/40" },
    ativa: { text: "Ativa", cls: "bg-[#2a1656] text-[#e9ddff] ring-1 ring-[#7c3aed]/60" },
    bloqueada: { text: "Bloqueada", cls: "bg-red-950/60 text-red-200 ring-1 ring-red-500/40" },
    ativo: { text: "Ativo", cls: "bg-[#2a1656] text-[#e9ddff] ring-1 ring-[#7c3aed]/60" },
    inativo: { text: "Inativo", cls: "bg-[#211a33] text-[#d8cdef] ring-1 ring-[#45356e]" },
    agendado: { text: "Agendado", cls: "bg-[#241547] text-[#d3b8ff] ring-1 ring-[#7c3aed]/50" },
    confirmado: { text: "Confirmado", cls: "bg-[#2a1656] text-[#e9ddff] ring-1 ring-[#7c3aed]/60" },
    concluido: { text: "Concluído", cls: "bg-[#211a33] text-[#d8cdef] ring-1 ring-[#45356e]" },
    cancelado: { text: "Cancelado", cls: "bg-red-950/60 text-red-200 ring-1 ring-red-500/40" },
    faltou: { text: "Faltou", cls: "bg-amber-950/70 text-amber-200 ring-1 ring-amber-500/40" },
    pendente: { text: "Pendente", cls: "bg-amber-950/70 text-amber-200 ring-1 ring-amber-500/40" },
    enviado: { text: "Enviado", cls: "bg-[#2a1656] text-[#e9ddff] ring-1 ring-[#7c3aed]/60" },
    respondido: { text: "Respondido", cls: "bg-[#241547] text-[#d3b8ff] ring-1 ring-[#7c3aed]/50" },
  };
  const item = map[status] ?? { text: status, cls: "bg-[#211a33] text-[#d8cdef] ring-1 ring-[#45356e]" };
  return (
    <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-bold ${item.cls}`}>
      {item.text}
    </span>
  );
}

// Situação da assinatura Stripe da clínica, em português claro.
function stripeStatusLabel(clinic: {
  stripeStatus: string;
  stripeLivemode: boolean | null;
}): string {
  const testSuffix = clinic.stripeLivemode === false ? " (modo teste)" : "";
  switch (clinic.stripeStatus) {
    case "active":
      return `Assinatura ativa${testSuffix}`;
    case "trialing":
      return `Assinatura em teste${testSuffix}`;
    case "past_due":
    case "unpaid":
      return `Assinatura atrasada${testSuffix}`;
    case "canceled":
      return `Assinatura cancelada${testSuffix}`;
    case "incomplete":
      return `Assinatura não concluída${testSuffix}`;
    default:
      return "Sem assinatura";
  }
}

function EmptyNote({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface)] px-4 py-5 text-center text-sm text-[var(--dim)]">
      {children}
    </p>
  );
}

/* ------------------------------------------------------- página de vendas */

const CHAT_EXAMPLE: Array<{ from: "patient" | "agent"; text: string }> = [
  { from: "patient", text: "Oi! Vocês atendem no sábado?" },
  {
    from: "agent",
    text: "Oi! Atendemos sim — sábado das 8h às 12h. Quer que eu veja um horário para você?",
  },
  { from: "patient", text: "Quero fazer uma limpeza. Quanto custa?" },
  {
    from: "agent",
    text: "A limpeza custa R$ 150 e dura cerca de 40 minutos. Tenho sábado às 9h livre. Posso reservar para você?",
  },
  { from: "patient", text: "Pode reservar!" },
  {
    from: "agent",
    text: "Reservado! Um dia antes e também 1 hora antes da consulta eu te mando um lembrete por aqui.",
  },
];

function ChatPreview() {
  const [step, setStep] = useState(1);
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const t = setInterval(() => {
      setStep((s) => (s >= CHAT_EXAMPLE.length + 2 ? 1 : s + 1));
    }, 1700);
    return () => clearInterval(t);
  }, []);
  const visible = CHAT_EXAMPLE.slice(0, Math.min(step, CHAT_EXAMPLE.length));
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [step]);
  return (
    <div className="ms-scene w-full max-w-sm">
    <div className="ms-card-3d relative w-full rounded-3xl border border-[#7c3aed]/40 bg-[#120f1d]/95 p-4">
      <div className="ms-chip-3d absolute -top-4 right-3 z-10 flex items-center gap-1.5 ms-purple-gradient rounded-full px-3 py-1.5 text-xs font-bold text-white shadow-lg" aria-hidden>
        <BellRing size={13} aria-hidden /> Lembrete 1h antes
      </div>
      <div className="ms-chip-3d ms-chip-3d-2 absolute -bottom-4 left-3 z-10 flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] px-3 py-1.5 text-xs font-bold text-[#e9ddff] shadow-lg ring-1 ring-[#7c3aed]/50" aria-hidden>
        <Check size={13} aria-hidden /> Consulta agendada
      </div>
      <div className="ms-layer-3d mb-3 flex items-center gap-3 border-b border-[var(--border)] pb-3">
        <span className="flex h-10 w-10 items-center justify-center rounded-full ms-purple-gradient text-white">
          <Bot size={20} aria-hidden />
        </span>
        <div>
          <p className="font-display text-sm font-bold text-[var(--text)]">
            Maria · atendente da clínica
          </p>
          <p className="text-xs font-semibold text-[var(--accent)]">online agora</p>
        </div>
      </div>
      <div ref={scrollRef} className="h-64 space-y-2 overflow-hidden">
        {visible.map((m, i) => (
          <div
            key={i}
            className={`ms-rise max-w-[85%] rounded-2xl px-3 py-2 text-sm leading-snug ${
              m.from === "patient"
                ? "ml-auto bg-[#3b1470] text-[#f3eaff] ring-1 ring-[#7c3aed]/50"
                : "bg-[#211a33] text-[#f8f4ff] ring-1 ring-[#3d2d68]"
            }`}
          >
            {m.text}
          </div>
        ))}
      </div>
      <p className="mt-3 text-center text-xs text-[var(--dim)]">
        Exemplo de conversa do agente com um paciente
      </p>
    </div>
    </div>
  );
}

function SalesPage({
  onLogin,
  onSignup,
}: {
  onLogin: () => void;
  onSignup: () => void;
}) {
  const monthlyPriceCents = useMonthlyPriceCents();
  const plans = usePlans();
  return (
    <div>
      {/* HERO */}
      <section className="relative overflow-hidden bg-[var(--accent-deep)] text-white">
        <div className="ms-orb ms-orb-a left-[-60px] top-[-40px] h-64 w-64 bg-[#7c3aed] opacity-50" aria-hidden />
        <div className="ms-orb ms-orb-b bottom-[-80px] right-[6%] h-72 w-72 bg-[#5b21b6] opacity-35" aria-hidden />
        <div className="ms-orb ms-orb-a bottom-[10%] left-[38%] h-40 w-40 bg-[#d3b8ff] opacity-10" aria-hidden />
        <div className="relative mx-auto grid max-w-6xl gap-10 px-4 pb-16 pt-12 md:grid-cols-2 md:items-center md:pt-16">
          <div>
            <p className="font-display text-sm font-bold uppercase tracking-[0.2em] text-[#c4a3ff]">
              Atendimento automático para clínicas
            </p>
            <h1 className="font-display mt-4 text-[1.85rem] font-extrabold leading-[1.14] min-[420px]:text-4xl md:text-5xl md:leading-[1.08]">
              Sua clínica atendendo no WhatsApp{" "}
              <span className="ms-h24 whitespace-nowrap">24 horas</span>, sem você
              precisar responder ninguém.
            </h1>
            <p className="mt-5 max-w-md text-lg text-[#e9ddff]/90">
              O agente conhece sua clínica pelo site oficial e pelo seu painel:
              horários, preços, serviços e planos. Ele agenda, lembra o
              paciente da consulta e chama de volta quem sumiu — sempre com as
              suas regras, sem inventar nada.
            </p>
            <div className="mt-7 flex flex-wrap items-end gap-5">
              <div>
                <p className="font-display text-4xl font-extrabold">
                  <span className="ms-price-text">{brl(monthlyPriceCents)}</span><span className="text-lg font-bold text-[#c4a3ff]">/mês</span>
                </p>
                <p className="text-sm text-[#cbbde6]">por clínica · <strong className="text-white">7 dias grátis</strong> para começar</p>
              </div>
              <button
                type="button"
                onClick={onSignup}
                className="inline-flex items-center gap-2 ms-purple-gradient rounded-2xl px-6 py-3.5 font-display text-base font-bold text-white shadow-[0_14px_30px_-10px_rgba(124,58,237,0.8)] transition hover:brightness-110"
              >
                Começar agora <ArrowRight size={18} aria-hidden />
              </button>
              <button
                type="button"
                onClick={onLogin}
                className="inline-flex items-center gap-2 rounded-2xl border border-[#a678f5]/60 px-6 py-3.5 font-display text-base font-bold text-white transition hover:bg-[#7c3aed]/20"
              >
                Entrar
              </button>
            </div>
          </div>
          <div className="flex justify-center md:justify-end">
            <ChatPreview />
          </div>
        </div>
      </section>

      {/* COMO FUNCIONA */}
      <section className="mx-auto max-w-6xl px-4 py-14">
        <h2 className="font-display text-2xl font-bold text-[var(--text)] md:text-3xl">
          Você define. O agente cumpre.
        </h2>
        <div className="mt-8 grid gap-8 md:grid-cols-3">
          {[
            {
              icon: Globe,
              title: "1 · A clínica entra uma vez",
              text: "O agente lê o site oficial da clínica e o dono completa o painel: horários de funcionamento, preços de cada serviço, planos e regras. Nada de chute — só o que foi definido.",
            },
            {
              icon: MessageCircleHeart,
              title: "2 · O paciente é atendido na hora",
              text: "Perguntou preço, horário ou plano? O agente responde com os dados reais da clínica, oferece horários e agenda a consulta no WhatsApp, a qualquer hora do dia ou da noite.",
            },
            {
              icon: BellRing,
              title: "3 · Ninguém esquece, ninguém some",
              text: "Lembrete 1 dia antes e 1 hora antes de cada consulta. E quem está inativo recebe um convite de retorno com ajuda para remarcar. Sua agenda cheia, sem esforço manual.",
            },
          ].map((f, i) => (
            <article
              key={f.title}
              className="ms-rise ms-tilt ms-card-pop rounded-3xl bg-[var(--surface)] p-6 ring-1 ring-[var(--border)]"
              style={{ animationDelay: `${i * 0.14}s` }}
            >
              <span className="ms-layer-3d flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--surface-2)] text-[var(--accent)] shadow-md">
                <f.icon size={24} aria-hidden />
              </span>
              <h3 className="font-display mt-4 text-lg font-bold text-[var(--text)]">{f.title}</h3>
              <p className="mt-2 leading-relaxed text-[var(--dim)]">{f.text}</p>
            </article>
          ))}
        </div>
      </section>

      {/* PAINEL */}
      <section className="bg-[var(--surface-2)]/60 py-14">
        <div className="mx-auto grid max-w-6xl items-center gap-10 px-4 md:grid-cols-2">
          <div>
            <h2 className="font-display text-2xl font-bold text-[var(--text)] md:text-3xl">
              O painel completo da sua clínica
            </h2>
            <ul className="mt-6 space-y-3 text-[var(--text)]">
              {[
                "Visão geral: clientes ativos, faturamento e planos em um só lugar",
                "Agenda com status de cada consulta — agendada, confirmada, concluída",
                "Clientes inativos listados para o agente chamar de volta",
                "Faturamento lançado e somado, mês a mês",
                "Teste o agente antes: converse com ele como se fosse um paciente",
              ].map((t) => (
                <li key={t} className="flex gap-3">
                  <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full ms-purple-gradient text-white">
                    <Check size={14} aria-hidden />
                  </span>
                  <span>{t}</span>
                </li>
              ))}
            </ul>
          </div>
          <div className="grid grid-cols-2 gap-4">
            {[
              { icon: Users, label: "Clientes ativos", value: "no painel" },
              { icon: PiggyBank, label: "Faturamento", value: "somado p/ você" },
              { icon: CalendarClock, label: "Lembretes", value: "1 dia e 1 hora antes" },
              { icon: Sparkles, label: "Reativação", value: "inativos de volta" },
            ].map((c, i) => (
              <div
                key={c.label}
                className="ms-rise ms-tilt ms-card-pop rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)]"
                style={{ animationDelay: `${i * 0.12}s` }}
              >
                <c.icon className="text-[var(--accent)]" size={22} aria-hidden />
                <p className="font-display mt-3 font-bold text-[var(--text)]">{c.label}</p>
                <p className="text-sm text-[var(--dim)]">{c.value}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* COMEÇAR — cartão de preço 3D: vai para login / cadastro */}
      <section id="comecar" className="relative overflow-hidden py-16">
        <div className="ms-orb ms-orb-b left-[8%] top-[6%] h-52 w-52 bg-[#7c3aed] opacity-25" aria-hidden />
        <div className="ms-orb ms-orb-a bottom-[4%] right-[10%] h-56 w-56 bg-[#5b21b6] opacity-25" aria-hidden />
        <div className="ms-scene relative mx-auto max-w-xl px-4">
          <div className="ms-card-3d relative overflow-hidden rounded-[2rem] border border-[#7c3aed]/40 bg-[var(--accent-deep)] p-7 text-center text-white sm:p-9">
            <div className="ms-orb ms-orb-a right-[-40px] top-[-50px] h-44 w-44 bg-[#5b21b6] opacity-35" aria-hidden />
            <div className="relative">
              <h2 className="font-display text-2xl font-bold md:text-3xl">
                Pronto para começar?
              </h2>
              <p className="mx-auto mt-2 max-w-sm text-[#e9ddff]/85">
                Crie a conta da sua clínica em menos de um minuto — ou entre se você já tem conta.
              </p>
              <p className="font-display mt-6 text-5xl font-extrabold">
                <span className="ms-price-text">{brl(monthlyPriceCents)}</span><span className="text-xl font-bold text-[#c4a3ff]">/mês</span>
              </p>
              <p className="text-sm text-[#cbbde6]">por clínica · <strong className="text-white">7 dias grátis</strong> · cancele quando quiser</p>
              <ul className="mx-auto mt-6 max-w-sm space-y-2.5 text-left text-[#e9ddff]/95">
                {[
                  "Atendimento automático no WhatsApp, 24 horas",
                  "Lembretes 1 dia e 1 hora antes de cada consulta",
                  "Reativação de clientes inativos",
                  "Painel completo da clínica, com as suas regras",
                ].map((t) => (
                  <li key={t} className="flex gap-2.5">
                    <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center ms-purple-gradient rounded-full text-white">
                      <Check size={12} aria-hidden />
                    </span>
                    <span>{t}</span>
                  </li>
                ))}
              </ul>
              <div className="mt-7 flex flex-col gap-3 sm:flex-row sm:justify-center">
                <button
                  type="button"
                  onClick={onSignup}
                  className="inline-flex items-center justify-center gap-2 ms-purple-gradient rounded-2xl px-6 py-3 font-display text-base font-bold text-white shadow-[0_14px_30px_-10px_rgba(124,58,237,0.8)] transition hover:brightness-110"
                >
                  Criar conta <ArrowRight size={18} aria-hidden />
                </button>
                <button
                  type="button"
                  onClick={onLogin}
                  className="inline-flex items-center justify-center gap-2 rounded-2xl border border-[#a678f5]/60 px-6 py-3 font-display text-base font-bold text-white transition hover:bg-[#7c3aed]/20"
                >
                  Já tenho conta — Entrar
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* PLANOS */}
      <section className="mx-auto max-w-6xl px-4 pb-16">
        <h2 className="font-display text-center text-2xl font-bold text-[var(--text)] md:text-3xl">
          Planos para a sua clínica
        </h2>
        <p className="mt-2 text-center font-semibold text-[var(--accent)]">
          7 dias grátis em qualquer plano
        </p>
        <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {plans.map((p) => (
            <article
              key={p.months}
              className="ms-rise rounded-3xl bg-[var(--surface)] p-6 text-center ring-1 ring-[var(--border)]"
            >
              <p className="font-display text-sm font-bold uppercase tracking-wider text-[var(--dim)]">
                {planLabel(p.months)}
              </p>
              <p className="font-display mt-3 text-3xl font-extrabold text-[var(--text)]">
                {brl(p.monthlyPriceCents)}
                <span className="text-base font-bold text-[var(--dim)]">/mês</span>
              </p>
              <p className="mt-2 text-sm text-[var(--dim)]">
                {p.commitment
                  ? `No cartão, compromisso de ${planLabel(p.months)}`
                  : "Sem compromisso, cancele quando quiser"}
              </p>
              <p className="mt-3 inline-block rounded-full ms-purple-gradient px-3 py-1 text-xs font-bold text-white">
                7 dias grátis
              </p>
              <button
                type="button"
                onClick={onSignup}
                className="mt-5 block w-full rounded-2xl border border-[#a678f5]/60 px-4 py-2.5 font-display text-sm font-bold text-[var(--text)] transition hover:bg-[#7c3aed]/20"
              >
                Começar grátis
              </button>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}

/* --------------------------------------------------------------- login */

// Página de login do SaaS: UM login só, no mesmo lugar, para todo
// mundo — a clínica entra no painel dela e os donos da MS (Maria e
// Samuel) entram no painel deles com o MESMO formulário de e-mail e
// senha. A ação `login` confere as credenciais dos dois lados e
// devolve quem entrou; não existe mais formulário separado de dono.
function AuthPage({
  initialTab,
  onClinicLogin,
  onAdminLogin,
}: {
  initialTab: "entrar" | "cadastro";
  onClinicLogin: (clinicId: number) => void;
  onAdminLogin: (ownerName: string, ownerSessionToken: string) => void;
}) {
  const queryClient = useQueryClient();
  const monthlyPriceCents = useMonthlyPriceCents();
  const [tab, setTab] = useState<"entrar" | "cadastro">(initialTab);
  useEffect(() => { setTab(initialTab); }, [initialTab]);

  // login
  const [loginEmail, setLoginEmail] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [showLoginPw, setShowLoginPw] = useState(false);
  const [loginError, setLoginError] = useState("");

  // cadastro
  const [regName, setRegName] = useState("");
  const [regOwner, setRegOwner] = useState("");
  const [regEmail, setRegEmail] = useState("");
  const [regPhone, setRegPhone] = useState("");
  const [regPassword, setRegPassword] = useState("");
  const [regConfirm, setRegConfirm] = useState("");
  const [showRegPw, setShowRegPw] = useState(false);
  const [regError, setRegError] = useState("");

  // Login único: o mesmo formulário serve para a clínica e para os
  // donos da MS. A ação `login` devolve quem entrou e cada um cai no
  // seu painel.
  const loginMut = useMutation({
    mutationFn: (args: { email: string; password: string }) => api.login(args),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ["clinics"] });
      if (res.kind === "dono" && res.owner) {
        onAdminLogin(res.owner.name, res.ownerSessionToken ?? "");
      } else if (res.clinic) {
        onClinicLogin(res.clinic.id);
      }
    },
    onError: (e) => setLoginError(friendlyAuthError(e, "Não foi possível entrar. Confira e-mail e senha.")),
  });

  const registerMut = useMutation({
    mutationFn: () => api.registerClinic({ name: regName.trim(), ownerName: regOwner.trim(), email: regEmail.trim(), phone: regPhone.trim(), password: regPassword }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ["clinics"] });
      onClinicLogin(res.id);
    },
    onError: (e) => setRegError(friendlyAuthError(e, "Não foi possível criar a conta. Tente de novo.")),
  });

  const submitLogin = (ev: FormEvent) => {
    ev.preventDefault();
    if (!loginEmail.trim()) { setLoginError("Informe o seu e-mail."); return; }
    if (!loginPassword) { setLoginError("Informe a sua senha."); return; }
    setLoginError("");
    loginMut.mutate({ email: loginEmail.trim(), password: loginPassword });
  };

  const submitRegister = (ev: FormEvent) => {
    ev.preventDefault();
    if (!regName.trim()) { setRegError("Informe o nome da clínica."); return; }
    if (!regEmail.trim()) { setRegError("Informe o e-mail da clínica."); return; }
    if (!regPassword) { setRegError("Crie uma senha."); return; }
    if (regPassword.length < 6) { setRegError("A senha precisa ter pelo menos 6 caracteres."); return; }
    if (regPassword !== regConfirm) { setRegError("As senhas não conferem. Digite a mesma senha nos dois campos."); return; }
    setRegError("");
    registerMut.mutate();
  };

  const switchTab = (t: "entrar" | "cadastro") => { setTab(t); setLoginError(""); setRegError(""); };

  return (
    <main className="mx-auto w-full max-w-md px-4 py-10 md:py-14">
      <div className="text-center">
        <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl ms-purple-gradient font-display text-lg font-extrabold text-white">MS</span>
        <h1 className="font-display mt-4 text-2xl font-extrabold text-[var(--text)]">
          {tab === "entrar" ? "Entrar na sua conta" : "Criar sua conta"}
        </h1>
        <p className="mt-1 text-sm text-[var(--dim)]">
          {tab === "entrar"
            ? "Um login só para clínicas e para os donos da MS."
            : `Cadastre sua clínica e comece com 7 dias grátis. Depois, ${brl(monthlyPriceCents)}/mês por clínica.`}
        </p>
      </div>

      {/* Abas Entrar / Criar conta */}
      <div className="mt-6 grid grid-cols-2 rounded-2xl bg-[var(--surface-2)] p-1" role="tablist" aria-label="Entrar ou criar conta">
        <button type="button" role="tab" aria-selected={tab === "entrar"} onClick={() => switchTab("entrar")} className={`rounded-xl px-4 py-2.5 font-display text-sm font-bold transition ${tab === "entrar" ? "ms-purple-gradient text-white shadow-sm" : "text-[var(--dim)]"}`}>
          Entrar
        </button>
        <button type="button" role="tab" aria-selected={tab === "cadastro"} onClick={() => switchTab("cadastro")} className={`rounded-xl px-4 py-2.5 font-display text-sm font-bold transition ${tab === "cadastro" ? "ms-purple-gradient text-white shadow-sm" : "text-[var(--dim)]"}`}>
          Criar conta
        </button>
      </div>

      <div className="mt-4 rounded-3xl bg-[var(--surface)] p-6 shadow-sm ring-1 ring-[var(--border)]">
        {tab === "entrar" ? (
          <form onSubmit={submitLogin} className="space-y-4" aria-label="Formulário de login">
            <Field label="E-mail">
              <input {...FIELDS.login.email} type="email" className={inputCls} value={loginEmail} onChange={(e) => setLoginEmail(e.target.value)} placeholder="seu@email.com" autoComplete="email" />
            </Field>
            <div>
              <label htmlFor="login-senha" className={labelCls}>Senha</label>
              <div className="flex gap-2">
                <input {...FIELDS.login.password} id="login-senha" type={showLoginPw ? "text" : "password"} className={inputCls} value={loginPassword} onChange={(e) => setLoginPassword(e.target.value)} placeholder="Sua senha" autoComplete="current-password" />
                <button type="button" className={btnGhost} onClick={() => setShowLoginPw((v) => !v)} aria-label={showLoginPw ? "Ocultar senha" : "Mostrar senha"}>
                  {showLoginPw ? <EyeOff size={17} aria-hidden /> : <Eye size={17} aria-hidden />}
                </button>
              </div>
            </div>
            {loginError && <p role="alert" className="rounded-xl bg-red-950/50 px-3 py-2 text-sm font-semibold text-[var(--danger)] ring-1 ring-red-500/30">{loginError}</p>}
            <button type="submit" disabled={loginMut.isPending} className={`${btnPrimary} w-full py-3 text-base`}>
              {loginMut.isPending ? "Entrando…" : "Entrar"} <ArrowRight size={18} aria-hidden />
            </button>
            <p className="text-center text-sm text-[var(--dim)]">
              Ainda não tem conta?{" "}
              <button type="button" onClick={() => switchTab("cadastro")} className="font-bold text-[var(--accent)] underline">Criar conta</button>
            </p>
          </form>
        ) : (
          <form onSubmit={submitRegister} className="space-y-4" aria-label="Formulário de cadastro">
            <Field label="Nome da clínica *">
              <input {...FIELDS.registerClinic.name} className={inputCls} value={regName} onChange={(e) => setRegName(e.target.value)} placeholder="Ex.: Clínica Sorriso" autoComplete="organization" />
            </Field>
            <Field label="Seu nome">
              <input {...FIELDS.registerClinic.ownerName} className={inputCls} value={regOwner} onChange={(e) => setRegOwner(e.target.value)} placeholder="Ex.: Dra. Ana Paula" autoComplete="name" />
            </Field>
            <Field label="E-mail *">
              <input {...FIELDS.registerClinic.email} type="email" className={inputCls} value={regEmail} onChange={(e) => setRegEmail(e.target.value)} placeholder="contato@suaclinica.com.br" autoComplete="email" />
            </Field>
            <Field label="Telefone / WhatsApp">
              <input {...FIELDS.registerClinic.phone} className={inputCls} value={regPhone} onChange={(e) => setRegPhone(e.target.value)} placeholder="(00) 90000-0000" autoComplete="tel" />
            </Field>
            <div>
              <label htmlFor="cadastro-senha" className={labelCls}>Senha *</label>
              <div className="flex gap-2">
                <input {...FIELDS.registerClinic.password} id="cadastro-senha" type={showRegPw ? "text" : "password"} className={inputCls} value={regPassword} onChange={(e) => setRegPassword(e.target.value)} placeholder="Mínimo 6 caracteres" autoComplete="new-password" />
                <button type="button" className={btnGhost} onClick={() => setShowRegPw((v) => !v)} aria-label={showRegPw ? "Ocultar senha" : "Mostrar senha"}>
                  {showRegPw ? <EyeOff size={17} aria-hidden /> : <Eye size={17} aria-hidden />}
                </button>
              </div>
            </div>
            <Field label="Confirmar senha *">
              <input type="password" className={inputCls} value={regConfirm} onChange={(e) => setRegConfirm(e.target.value)} placeholder="Digite a senha de novo" autoComplete="new-password" aria-label="Confirmar senha" />
            </Field>
            {regError && <p role="alert" className="rounded-xl bg-red-950/50 px-3 py-2 text-sm font-semibold text-[var(--danger)] ring-1 ring-red-500/30">{regError}</p>}
            <button type="submit" disabled={registerMut.isPending} className={`${btnPrimary} w-full py-3 text-base`}>
              {registerMut.isPending ? "Criando conta…" : "Criar minha conta"} <ArrowRight size={18} aria-hidden />
            </button>
            <p className="text-center text-xs text-[var(--dim)]">Ao criar a conta, você já entra no painel para montar serviços, preços, horários e regras. A cobrança é ativada depois, junto com a equipe da MS.</p>
            <p className="text-center text-sm text-[var(--dim)]">
              Já tem conta?{" "}
              <button type="button" onClick={() => switchTab("entrar")} className="font-bold text-[var(--accent)] underline">Entrar</button>
            </p>
          </form>
        )}
      </div>
    </main>
  );
}

/* ---------------------------------------------------------- super admin */

function BillingForm({
  clinic,
  onDone,
}: {
  clinic: ClinicListItem;
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const [planName, setPlanName] = useState(clinic.planName);
  const [price, setPrice] = useState(centsToInput(clinic.monthlyPriceCents));
  const [lifetime, setLifetime] = useState(clinic.lifetime);
  const [error, setError] = useState("");
  const save = useMutation({
    mutationFn: () =>
      api.setClinicBilling({
        clinicId: clinic.id,
        planName: planName.trim() || "MS Mensal",
        monthlyPriceCents: inputToCents(price),
        lifetime,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["clinics"] });
      onDone();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Não foi possível salvar."),
  });
  return (
    <div className="mt-4 space-y-3 rounded-2xl bg-[var(--surface-2)] p-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Plano">
          <input {...FIELDS.setClinicBilling.planName} className={inputCls} value={planName} onChange={(e) => setPlanName(e.target.value)} aria-label="Nome do plano" />
        </Field>
        <Field label="Mensalidade (R$)">
          <input className={inputCls} value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" aria-label="Mensalidade em reais" />
        </Field>
      </div>
      <label className="flex min-h-9 cursor-pointer items-center gap-3 font-semibold text-[var(--text)]">
        <input
          type="checkbox"
          className="h-5 w-5 accent-[#7c3aed]"
          checked={lifetime}
          onChange={(e) => setLifetime(e.target.checked)}
        />
        Conta vitalícia — acesso para sempre, sem mensalidade e sem bloqueio
      </label>
      {error && <p role="alert" className="text-sm font-semibold text-[var(--danger)]">{error}</p>}
      <div className="flex gap-2">
        <button type="button" className={btnPrimary} disabled={save.isPending} onClick={() => save.mutate()}>
          Salvar plano
        </button>
        <button type="button" className={btnGhost} onClick={onDone}>
          Cancelar
        </button>
      </div>
    </div>
  );
}

function OwnersSection() {
  const owners = useQuery({ queryKey: ["owners"], queryFn: () => api.getOwners({}) });
  return (
    <section className="mt-5 rounded-3xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]" aria-label="Donos da MS e divisão da receita">
      <p className="font-bold text-[var(--text)]">Donos da MS — divisão automática da receita</p>
      <p className="mt-1 text-sm text-[var(--dim)]">
        A MS tem dois donos. Cada mensalidade recebida das clínicas é dividida automaticamente:
        50% para cada dono. Os valores abaixo são a parte de cada um nas mensalidades ativas deste mês.
      </p>
      {owners.isPending && <p className="mt-3 text-sm text-[var(--dim)]">Carregando donos…</p>}
      {owners.error && (
        <p role="alert" className="mt-3 text-sm font-semibold text-[var(--danger)]">
          Não foi possível carregar os donos. Recarregue a página.
        </p>
      )}
      {owners.data && (
        <>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {owners.data.owners.map((o) => (
              <div key={o.id} className="rounded-2xl bg-[var(--surface-2)] p-4">
                <p className="flex items-center gap-2 font-display text-lg font-bold text-[var(--text)]">
                  <Crown size={18} aria-hidden className="text-[var(--accent)]" /> {o.name}
                </p>
                <p className="mt-1 text-sm text-[var(--dim)]">
                  Parte na receita: <strong className="text-[var(--text)]">{o.sharePercent}%</strong> de cada pagamento
                </p>
                <p className="mt-2 font-display text-2xl font-bold text-[var(--text)]">
                  {brl(o.monthlyShareCents)}
                  <span className="text-sm font-semibold text-[var(--dim)]"> /mês</span>
                </p>
              </div>
            ))}
          </div>
          <p className="mt-3 text-sm text-[var(--dim)]">
            Receita de mensalidades ativas: <strong className="text-[var(--text)]">{brl(owners.data.monthlyRevenueCents)}/mês</strong>{" "}
            de {owners.data.payingClinics}{" "}
            {owners.data.payingClinics === 1 ? "clínica pagante" : "clínicas pagantes"} — dividida automaticamente entre os dois donos.
          </p>
        </>
      )}
    </section>
  );
}

function PlatformSettingsSection({
  clinics,
  adminToken,
}: {
  clinics: ClinicListItem[];
  adminToken: string;
}) {
  const queryClient = useQueryClient();
  const settings = useQuery({
    queryKey: ["platform-settings"],
    queryFn: () => api.getPlatformSettings({ ownerSessionToken: adminToken }),
    enabled: Boolean(adminToken),
  });
  const numbers = useQuery({
    queryKey: ["platform-kapso-numbers"],
    queryFn: () =>
      api.listPlatformKapsoNumbers({ ownerSessionToken: adminToken }),
    enabled: Boolean(adminToken),
  });
  const [priceInput, setPriceInput] = useState("");
  const [priceDirty, setPriceDirty] = useState(false);
  const [priceMsg, setPriceMsg] = useState("");
  const [priceError, setPriceError] = useState("");
  const [kapsoToken, setKapsoToken] = useState("");
  const [showKapsoToken, setShowKapsoToken] = useState(false);
  const [kapsoMsg, setKapsoMsg] = useState("");
  const [kapsoError, setKapsoError] = useState("");
  const [stripeKey, setStripeKey] = useState("");
  const [showStripeKey, setShowStripeKey] = useState(false);
  const [stripeConfirmReplace, setStripeConfirmReplace] = useState(false);
  const [stripeMsg, setStripeMsg] = useState("");
  const [stripeError, setStripeError] = useState("");
  const [selectedClinic, setSelectedClinic] = useState<Record<string, string>>(
    {},
  );

  useEffect(() => {
    if (settings.data && !priceDirty) {
      setPriceInput(centsToInput(settings.data.monthlyPriceCents));
    }
  }, [settings.data, priceDirty]);

  const invalidatePlatform = () => {
    void queryClient.invalidateQueries({ queryKey: ["platform-settings"] });
    void queryClient.invalidateQueries({
      queryKey: ["platform-kapso-numbers"],
    });
    void queryClient.invalidateQueries({ queryKey: ["public-config"] });
    void queryClient.invalidateQueries({ queryKey: ["clinics"] });
  };

  const savePrice = useMutation({
    mutationFn: () =>
      api.setMonthlyPrice({
        ownerSessionToken: adminToken,
        monthlyPriceCents: inputToCents(priceInput),
      }),
    onSuccess: (res) => {
      setPriceDirty(false);
      setPriceInput(centsToInput(res.monthlyPriceCents));
      setPriceError("");
      setPriceMsg(
        `Valor mensal salvo: ${brl(res.monthlyPriceCents)}/mês por clínica. Ele já aparece na página de vendas e vale para clínicas novas.${
          res.stripeConfigured
            ? " Na Stripe, o novo valor vale para as próximas assinaturas; quem já assina mantém o preço dela."
            : ""
        }${res.stripeWarning ? ` ${res.stripeWarning}` : ""}`,
      );
      invalidatePlatform();
    },
    onError: (e) =>
      setPriceError(
        e instanceof Error ? e.message : "Não foi possível salvar o valor.",
      ),
  });

  const saveKapsoToken = useMutation({
    mutationFn: () =>
      api.setPlatformKapsoToken({
        ownerSessionToken: adminToken,
        kapsoToken: kapsoToken.trim(),
      }),
    onSuccess: (res) => {
      setKapsoToken("");
      setShowKapsoToken(false);
      setKapsoError("");
      setKapsoMsg(
        `Conta Kapso da MS salva e confirmada (${res.numbersCount} número(s) na conta). Agora vincule cada número à sua clínica abaixo.`,
      );
      invalidatePlatform();
    },
    onError: (e) =>
      setKapsoError(
        e instanceof Error ? e.message : "Não foi possível salvar a chave.",
      ),
  });

  const saveStripeKey = useMutation({
    mutationFn: () =>
      api.setPlatformStripeKey({
        ownerSessionToken: adminToken,
        stripeSecretKey: stripeKey.trim(),
        confirmReplace: stripeConfirmReplace,
      }),
    onSuccess: (res) => {
      setStripeKey("");
      setShowStripeKey(false);
      setStripeConfirmReplace(false);
      setStripeError("");
      setStripeMsg(
        res.stripeMode === "teste"
          ? "Cobrança conectada em MODO TESTE. Nenhum cartão de verdade é cobrado: teste com o cartão 4242 4242 4242 4242 (qualquer validade futura e qualquer CVC). Quando estiver tudo certo, cole a chave sk_live_ para valer de verdade."
          : "Cobrança conectada em MODO REAL. As clínicas já podem assinar pelo painel delas e o pagamento cai na sua conta Stripe.",
      );
      invalidatePlatform();
    },
    onError: (e) =>
      setStripeError(
        e instanceof Error ? e.message : "Não foi possível salvar a chave.",
      ),
  });

  const bindNumber = useMutation({
    mutationFn: (args: { clinicId: number; phoneNumberId: string }) =>
      api.bindClinicWhatsApp({ ownerSessionToken: adminToken, ...args }),
    onSuccess: (res) => {
      setKapsoError("");
      setKapsoMsg(
        `Número ${res.whatsappNumber} vinculado${res.kapsoNumberType === "sandbox" ? " em modo de teste" : ""}. A clínica já pode receber atendimento neste WhatsApp.`,
      );
      invalidatePlatform();
    },
    onError: (e) =>
      setKapsoError(
        e instanceof Error ? e.message : "Não foi possível vincular o número.",
      ),
  });

  const unbindNumber = useMutation({
    mutationFn: (clinicId: number) =>
      api.unbindClinicWhatsApp({ ownerSessionToken: adminToken, clinicId }),
    onSuccess: () => {
      setKapsoError("");
      setKapsoMsg("Número desvinculado da clínica.");
      invalidatePlatform();
    },
    onError: (e) =>
      setKapsoError(
        e instanceof Error ? e.message : "Não foi possível desvincular agora.",
      ),
  });

  if (!adminToken) {
    return (
      <section className="mt-5 rounded-3xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
        <p className="font-bold text-[var(--text)]">
          Valor mensal, conta Kapso e cobrança da MS
        </p>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Para alterar o valor mensal, vincular números de WhatsApp ou
          conectar a cobrança, saia e
          entre de novo com o acesso de dona. É uma proteção extra para essas
          configurações.
        </p>
      </section>
    );
  }

  return (
    <section
      className="mt-5 space-y-5 rounded-3xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]"
      aria-label="Configurações da plataforma MS"
    >
      <div>
        <h2 className="font-display text-lg font-bold text-[var(--text)]">
          Valor mensal da MS
        </h2>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Este é o valor por clínica mostrado na página de vendas e usado como
          mensalidade padrão de clínica nova. Clínicas já cadastradas mantêm a
          mensalidade delas — para mudar uma clínica específica, use “Plano e
          cobrança” no cartão dela.
        </p>
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <div className="min-w-48 flex-1 sm:max-w-xs">
            <Field label="Valor mensal por clínica (R$)">
              <input
                className={inputCls}
                value={priceInput}
                onChange={(e) => {
                  setPriceInput(e.target.value);
                  setPriceDirty(true);
                  setPriceMsg("");
                }}
                inputMode="decimal"
                placeholder="499,90"
                aria-label="Valor mensal da MS em reais"
              />
            </Field>
          </div>
          <button
            type="button"
            className={btnPrimary}
            disabled={savePrice.isPending || settings.isPending}
            onClick={() => {
              setPriceError("");
              setPriceMsg("");
              savePrice.mutate();
            }}
          >
            {savePrice.isPending ? "Salvando…" : "Salvar valor"}
          </button>
        </div>
        {settings.data && (
          <p className="mt-2 text-sm text-[var(--dim)]">
            Valor atual:{" "}
            <strong className="text-[var(--text)]">
              {brl(settings.data.monthlyPriceCents)}/mês
            </strong>
          </p>
        )}
        {priceMsg && (
          <p role="status" className="mt-2 font-semibold text-[var(--accent)]">
            {priceMsg}
          </p>
        )}
        {priceError && (
          <p role="alert" className="mt-2 font-semibold text-[var(--danger)]">
            {priceError}
          </p>
        )}
      </div>

      <div className="border-t border-[var(--border)] pt-5">
        <h2 className="font-display flex items-center gap-2 text-lg font-bold text-[var(--text)]">
          <MessageCircle size={20} className="text-[var(--accent)]" aria-hidden />
          Conta Kapso da MS
        </h2>
        <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
          Todas as clínicas conectam pela sua conta Kapso (projeto Ms). Cole a
          chave uma única vez aqui; a clínica não cola chave nenhuma. Depois,
          vincule cada número da sua conta à clínica certa.
        </p>
        {settings.data && (
          <p className="mt-2 text-sm text-[var(--dim)]">
            {settings.data.kapsoConfigured
              ? `Chave salva: ${settings.data.kapsoTokenPreview}`
              : "Nenhuma chave salva ainda."}
          </p>
        )}
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <div className="min-w-64 flex-1">
            <label className={labelCls} htmlFor="platform-kapso-token">
              Chave de API da sua conta Kapso
            </label>
            <div className="flex gap-2">
              <input
                id="platform-kapso-token"
                type={showKapsoToken ? "text" : "password"}
                className={inputCls}
                value={kapsoToken}
                onChange={(e) => setKapsoToken(e.target.value)}
                placeholder={
                  settings.data?.kapsoConfigured
                    ? "Cole aqui somente para trocar a chave"
                    : "Cole aqui a chave do projeto Ms"
                }
                autoComplete="off"
              />
              <button
                type="button"
                className={btnGhost}
                onClick={() => setShowKapsoToken((v) => !v)}
                aria-label={showKapsoToken ? "Ocultar chave" : "Mostrar chave"}
              >
                {showKapsoToken ? (
                  <EyeOff size={17} aria-hidden />
                ) : (
                  <Eye size={17} aria-hidden />
                )}
              </button>
            </div>
          </div>
          <button
            type="button"
            className={btnPrimary}
            disabled={saveKapsoToken.isPending || kapsoToken.trim().length < 8}
            onClick={() => {
              setKapsoError("");
              setKapsoMsg("");
              saveKapsoToken.mutate();
            }}
          >
            <KeyRound size={16} aria-hidden />
            {saveKapsoToken.isPending ? "Confirmando na Kapso…" : "Salvar chave"}
          </button>
        </div>

        <div className="mt-4 rounded-2xl bg-[var(--surface-2)] p-4 text-sm leading-relaxed text-[var(--dim)]">
          <p className="font-bold text-[var(--text)]">
            Para conectar o número de uma clínica nova
          </p>
          <ol className="mt-1 list-decimal space-y-1 pl-5">
            <li>
              Na sua Kapso, abra <strong className="text-[var(--text)]">Phone numbers → + Number</strong> e
              conecte o número da clínica pelo fluxo da Meta, com a autorização
              dela.
            </li>
            <li>Volte aqui, toque em “Atualizar lista”.</li>
            <li>Escolha a clínica ao lado do número e toque em “Vincular”.</li>
          </ol>
          <a
            href="https://app.kapso.ai/"
            target="_blank"
            rel="noreferrer"
            className="mt-2 inline-flex items-center gap-1.5 font-bold text-[var(--accent)] underline"
          >
            Abrir minha Kapso <ExternalLink size={15} aria-hidden />
          </a>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-bold text-[var(--text)]">
            Números na conta Kapso da MS
          </h3>
          <button
            type="button"
            className={btnGhost}
            disabled={numbers.isFetching}
            onClick={() => void numbers.refetch()}
          >
            <RefreshCw size={16} aria-hidden />
            {numbers.isFetching ? "Atualizando…" : "Atualizar lista"}
          </button>
        </div>
        {numbers.isPending && (
          <p className="mt-2 text-sm text-[var(--dim)]">Carregando números…</p>
        )}
        {numbers.error && (
          <p role="alert" className="mt-2 font-semibold text-[var(--danger)]">
            {numbers.error instanceof Error
              ? numbers.error.message
              : "Não foi possível listar os números agora."}
          </p>
        )}
        {numbers.data && numbers.data.numbers.length === 0 && (
          <p className="mt-2 text-sm text-[var(--dim)]">
            {numbers.data.kapsoConfigured
              ? "Nenhum número encontrado nesta conta ainda. Conecte um número na Kapso e atualize a lista."
              : "Salve a chave da sua conta Kapso para ver os números aqui."}
          </p>
        )}
        {numbers.data && numbers.data.numbers.length > 0 && (
          <ul className="mt-3 space-y-3">
            {numbers.data.numbers.map((n) => {
              const chosenClinicId =
                selectedClinic[n.phoneNumberId] ??
                (n.linkedClinicId
                  ? String(n.linkedClinicId)
                  : clinics[0]
                    ? String(clinics[0].id)
                    : "");
              return (
                <li
                  key={n.phoneNumberId}
                  className="rounded-2xl bg-[var(--surface-2)] p-4"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <Phone size={17} className="text-[var(--accent)]" aria-hidden />
                    <strong className="text-[var(--text)]">
                      {n.display || n.normalized}
                    </strong>
                    <span className="rounded-full bg-[var(--surface)] px-2.5 py-0.5 text-xs font-bold text-[var(--dim)] ring-1 ring-[var(--border)]">
                      {n.sandbox ? "Número de teste" : "Número da clínica"}
                    </span>
                    {n.linkedClinicName && (
                      <span className="text-sm font-semibold text-[var(--accent)]">
                        Vinculado a {n.linkedClinicName}
                      </span>
                    )}
                  </div>
                  <div className="mt-3 flex flex-wrap items-end gap-3">
                    <div className="min-w-56 flex-1 sm:max-w-sm">
                      <Field label="Clínica deste número">
                        <select
                          className={inputCls}
                          value={chosenClinicId}
                          onChange={(e) =>
                            setSelectedClinic((prev) => ({
                              ...prev,
                              [n.phoneNumberId]: e.target.value,
                            }))
                          }
                          aria-label={`Clínica do número ${n.display || n.normalized}`}
                        >
                          {clinics.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      </Field>
                    </div>
                    <button
                      type="button"
                      className={btnPrimary}
                      disabled={
                        bindNumber.isPending ||
                        !chosenClinicId ||
                        Number(chosenClinicId) === n.linkedClinicId
                      }
                      onClick={() =>
                        bindNumber.mutate({
                          clinicId: Number(chosenClinicId),
                          phoneNumberId: n.phoneNumberId,
                        })
                      }
                    >
                      {n.linkedClinicId ? "Vincular a esta clínica" : "Vincular"}
                    </button>
                    {n.linkedClinicId && (
                      <button
                        type="button"
                        className="inline-flex items-center gap-2 rounded-xl px-3 py-2 font-semibold text-[var(--danger)]"
                        disabled={unbindNumber.isPending}
                        onClick={() => unbindNumber.mutate(n.linkedClinicId!)}
                      >
                        Desvincular
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {kapsoMsg && (
          <p role="status" className="mt-3 font-semibold text-[var(--accent)]">
            {kapsoMsg}
          </p>
        )}
        {kapsoError && (
          <p role="alert" className="mt-3 font-semibold text-[var(--danger)]">
            {kapsoError}
          </p>
        )}
      </div>

      <div className="border-t border-[var(--border)] pt-5">
        <h2 className="font-display flex items-center gap-2 text-lg font-bold text-[var(--text)]">
          <Wallet size={20} className="text-[var(--accent)]" aria-hidden />
          Cobrança (Stripe)
        </h2>
        <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
          Cole a chave secreta da sua conta Stripe uma única vez aqui. O
          sistema confirma a chave, cria o produto e o preço mensal (
          {settings.data ? brl(settings.data.monthlyPriceCents) : "valor do painel"}
          /mês por clínica) e registra o aviso de pagamentos — você não
          precisa configurar mais nada na Stripe. A clínica assina pelo
          painel dela, com cartão, e a MS ativa a assinatura sozinha quando
          o pagamento confirma.
        </p>
        {settings.data && (
          <p className="mt-2 text-sm text-[var(--dim)]">
            {settings.data.stripeConfigured ? (
              <>
                Situação:{" "}
                <strong className="text-[var(--text)]">
                  {settings.data.stripeMode === "teste"
                    ? "conectada em modo teste (não cobra cartão de verdade)"
                    : "conectada em modo real"}
                </strong>{" "}
                · chave salva: {settings.data.stripeKeyPreview}
                {settings.data.stripeActiveSubscriptions > 0
                  ? ` · ${settings.data.stripeActiveSubscriptions} assinatura(s) viva(s)`
                  : ""}
              </>
            ) : (
              "Situação: cobrança ainda não conectada. Nenhuma clínica é cobrada nem bloqueada enquanto isso."
            )}
          </p>
        )}
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <div className="min-w-64 flex-1">
            <label className={labelCls} htmlFor="platform-stripe-key">
              Chave secreta da sua conta Stripe
            </label>
            <div className="flex gap-2">
              <input
                id="platform-stripe-key"
                type={showStripeKey ? "text" : "password"}
                className={inputCls}
                value={stripeKey}
                onChange={(e) => setStripeKey(e.target.value)}
                placeholder={
                  settings.data?.stripeConfigured
                    ? "Cole aqui somente para trocar a chave"
                    : "sk_test_... para testar ou sk_live_... para valer"
                }
                autoComplete="off"
              />
              <button
                type="button"
                className={btnGhost}
                onClick={() => setShowStripeKey((v) => !v)}
                aria-label={showStripeKey ? "Ocultar chave" : "Mostrar chave"}
              >
                {showStripeKey ? (
                  <EyeOff size={17} aria-hidden />
                ) : (
                  <Eye size={17} aria-hidden />
                )}
              </button>
            </div>
          </div>
          <button
            type="button"
            className={btnPrimary}
            disabled={saveStripeKey.isPending || stripeKey.trim().length < 8}
            onClick={() => {
              setStripeError("");
              setStripeMsg("");
              saveStripeKey.mutate();
            }}
          >
            <KeyRound size={16} aria-hidden />
            {saveStripeKey.isPending ? "Confirmando na Stripe…" : "Salvar chave"}
          </button>
        </div>
        {settings.data?.stripeConfigured &&
          settings.data.stripeActiveSubscriptions > 0 && (
            <label className="mt-3 flex cursor-pointer items-start gap-3 rounded-2xl bg-[var(--surface-2)] p-4 text-sm font-semibold text-[var(--text)]">
              <input
                type="checkbox"
                className="mt-0.5 h-5 w-5 shrink-0 accent-[#7c3aed]"
                checked={stripeConfirmReplace}
                onChange={(e) => setStripeConfirmReplace(e.target.checked)}
              />
              <span>
                Entendo que trocar a chave (de conta ou de teste para real)
                não cancela as {settings.data.stripeActiveSubscriptions}{" "}
                assinatura(s) viva(s): os próximos pagamentos delas continuam
                na conta antiga, e só as novas assinaturas usam a nova chave.
              </span>
            </label>
          )}
        <div className="mt-4 rounded-2xl bg-[var(--surface-2)] p-4 text-sm leading-relaxed text-[var(--dim)]">
          <p className="font-bold text-[var(--text)]">Como pegar a chave</p>
          <ol className="mt-1 list-decimal space-y-1 pl-5">
            <li>
              Entre na sua conta em{" "}
              <strong className="text-[var(--text)]">stripe.com</strong> (ou
              crie a conta, se ainda não tiver).
            </li>
            <li>
              Abra <strong className="text-[var(--text)]">Developers → API keys</strong>.
            </li>
            <li>
              Copie a <strong className="text-[var(--text)]">Secret key</strong>:
              a de teste começa com <strong className="text-[var(--text)]">sk_test_</strong> e
              a real com <strong className="text-[var(--text)]">sk_live_</strong>.
            </li>
            <li>Cole aqui em cima e toque em “Salvar chave”. Pronto.</li>
          </ol>
          <p className="mt-2">
            Para testar antes de valer: salve a chave de teste, assine pelo
            painel de uma clínica com o cartão{" "}
            <strong className="text-[var(--text)]">4242 4242 4242 4242</strong>{" "}
            (validade futura qualquer, CVC qualquer) e confira a assinatura
            ativa no cartão da clínica aqui no painel. Depois cole a chave
            real (sk_live_) para começar a cobrar de verdade.
          </p>
          <a
            href="https://dashboard.stripe.com/apikeys"
            target="_blank"
            rel="noreferrer"
            className="mt-2 inline-flex items-center gap-1.5 font-bold text-[var(--accent)] underline"
          >
            Abrir minha Stripe <ExternalLink size={15} aria-hidden />
          </a>
        </div>
        {stripeMsg && (
          <p role="status" className="mt-3 font-semibold text-[var(--accent)]">
            {stripeMsg}
          </p>
        )}
        {stripeError && (
          <p role="alert" className="mt-3 font-semibold text-[var(--danger)]">
            {stripeError}
          </p>
        )}
      </div>
    </section>
  );
}

function SuperAdmin({
  onOpenClinic,
  onLogout,
  adminName = "",
  adminToken = "",
}: {
  onOpenClinic: (id: number) => void;
  onLogout: () => void;
  adminName?: string;
  adminToken?: string;
}) {
  const queryClient = useQueryClient();
  const clinics = useQuery({ queryKey: ["clinics"], queryFn: () => api.listClinics({}) });
  const [filter, setFilter] = useState<"todas" | "trial" | "ativa" | "bloqueada">("todas");
  const [confirmBlockId, setConfirmBlockId] = useState<number | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [billingId, setBillingId] = useState<number | null>(null);

  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ["clinics"] });
  const setStatus = useMutation({
    mutationFn: (args: { clinicId: number; status: "trial" | "ativa" | "bloqueada" }) =>
      api.setClinicStatus(args),
    onSuccess: () => {
      setConfirmBlockId(null);
      invalidate();
    },
  });
  const remove = useMutation({
    mutationFn: (clinicId: number) => api.deleteClinic({ clinicId }),
    onSuccess: () => {
      setConfirmDeleteId(null);
      invalidate();
    },
  });

  const all = clinics.data?.clinics ?? [];
  const counts = {
    todas: all.length,
    trial: all.filter((c) => c.status === "trial").length,
    ativa: all.filter((c) => c.status === "ativa").length,
    bloqueada: all.filter((c) => c.status === "bloqueada").length,
  };
  const mrr = all
    .filter((c) => c.status === "ativa" && !c.lifetime)
    .reduce((s, c) => s + c.monthlyPriceCents, 0);
  const visible = filter === "todas" ? all : all.filter((c) => c.status === filter);

  return (
    <main className="mx-auto max-w-6xl px-4 py-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-[var(--text)] md:text-3xl">
            Painel dos donos — todas as clínicas
          </h1>
          <p className="mt-1 text-[var(--dim)]">
            Acompanhe, ative, bloqueie e defina o plano de cada clínica.
          </p>
        </div>
        <button
          type="button"
          onClick={onLogout}
          aria-label="Sair do painel dos donos"
          className="inline-flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 font-bold text-[var(--danger)] transition hover:bg-[var(--surface-2)]"
        >
          <LogOut size={17} aria-hidden /> Sair
        </button>
      </div>
      {adminName && (
        <p className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] px-3 py-1 text-sm font-bold text-[var(--text)]">
          <ShieldCheck size={14} aria-hidden className="text-[var(--accent)]" />
          Sessão do dono: {adminName}
        </p>
      )}

      <OwnersSection />
      <PlatformSettingsSection clinics={all} adminToken={adminToken} />

      <div className="mt-6 flex flex-wrap gap-2" role="group" aria-label="Filtrar clínicas por situação">
        {(
          [
            { key: "todas", label: `Todas (${counts.todas})` },
            { key: "trial", label: `Em teste (${counts.trial})` },
            { key: "ativa", label: `Ativas (${counts.ativa})` },
            { key: "bloqueada", label: `Bloqueadas (${counts.bloqueada})` },
          ] as const
        ).map((b) => (
          <button
            key={b.key}
            type="button"
            onClick={() => setFilter(b.key)}
            aria-pressed={filter === b.key}
            className={`rounded-full px-4 py-2 font-bold ${
              filter === b.key
                ? "ms-purple-gradient text-[var(--accent-ink)]"
                : "border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
            }`}
          >
            {b.label}
          </button>
        ))}
        <span className="ml-auto inline-flex items-center gap-2 rounded-full bg-[var(--surface-2)] px-4 py-2 font-bold text-[var(--text)]">
          <Wallet size={16} aria-hidden /> Mensalidades ativas: {brl(mrr)}/mês
        </span>
      </div>

      {clinics.isPending && <p className="mt-8 text-[var(--dim)]">Carregando clínicas…</p>}
      {clinics.error && (
        <p role="alert" className="mt-8 font-semibold text-[var(--danger)]">
          Não foi possível carregar as clínicas. Recarregue a página.
        </p>
      )}
      {clinics.data && visible.length === 0 && (
        <div className="mt-8">
          <EmptyNote>
            {all.length === 0
              ? "Nenhuma clínica cadastrada ainda. Cadastre a primeira pela página de vendas."
              : "Nenhuma clínica nesta situação."}
          </EmptyNote>
        </div>
      )}

      <div className="mt-6 grid gap-4 md:grid-cols-2">
        {visible.map((c) => (
          <article key={c.id} className="rounded-3xl bg-[var(--surface)] p-5 shadow-sm ring-1 ring-[var(--border)]">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="font-display text-lg font-bold text-[var(--text)]">{c.name}</h2>
                <p className="text-sm text-[var(--dim)]">
                  {[c.specialty, c.city].filter(Boolean).join(" · ") || "—"}
                  {c.ownerName ? ` · ${c.ownerName}` : ""}
                </p>
              </div>
              <div className="flex flex-col items-end gap-1">
                <StatusBadge status={c.status} />
                {c.lifetime && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-2)] px-2.5 py-0.5 text-xs font-bold text-[var(--accent)]">
                    <Crown size={12} aria-hidden /> Vitalícia
                  </span>
                )}
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-bold ${
                    c.whatsappConnected
                      ? "bg-[#2a1656] text-[#e9ddff] ring-1 ring-[#7c3aed]/60"
                      : "bg-[#211a33] text-[#d8cdef] ring-1 ring-[#45356e]"
                  }`}
                >
                  <MessageCircle size={12} aria-hidden />
                  {c.whatsappConnected
                    ? `WhatsApp conectado${c.whatsappNumber ? ` · ${c.whatsappNumber}` : ""}`
                    : "WhatsApp não conectado"}
                </span>
              </div>
            </div>
            <dl className="mt-4 grid grid-cols-3 gap-3 text-center">
              <div className="rounded-2xl bg-[var(--surface-2)] px-2 py-3">
                <dt className="text-xs font-semibold text-[var(--dim)]">Pacientes ativos</dt>
                <dd className="font-display text-lg font-bold text-[var(--text)]">{c.patientsActive}</dd>
              </div>
              <div className="rounded-2xl bg-[var(--surface-2)] px-2 py-3">
                <dt className="text-xs font-semibold text-[var(--dim)]">Faturamento</dt>
                <dd className="font-display text-lg font-bold text-[var(--text)]">{brl(c.revenueCents)}</dd>
              </div>
              <div className="rounded-2xl bg-[var(--surface-2)] px-2 py-3">
                <dt className="text-xs font-semibold text-[var(--dim)]">Consultas futuras</dt>
                <dd className="font-display text-lg font-bold text-[var(--text)]">{c.upcomingAppointments}</dd>
              </div>
            </dl>
            <p className="mt-3 text-sm text-[var(--dim)]">
              Plano: <strong className="text-[var(--text)]">{c.planName}</strong>
              {c.lifetime
                ? " · vitalícia"
                : c.planMonths
                  ? ` · ${planLabel(c.planMonths)} · ${brl(c.planMonthlyPriceCents ?? c.monthlyPriceCents)}/mês${c.commitmentEndsAt ? ` · compromisso até ${fmtDateBR(c.commitmentEndsAt)}` : ""}`
                  : ` · ${brl(c.monthlyPriceCents)}/mês`}
            </p>
            <p className="mt-1 text-sm text-[var(--dim)]">
              Cobrança:{" "}
              <strong className="text-[var(--text)]">
                {c.lifetime ? "vitalícia, sem cobrança" : stripeStatusLabel(c)}
              </strong>
            </p>

            {confirmBlockId === c.id ? (
              <div className="mt-4 rounded-2xl border border-[var(--danger)] p-4" role="alertdialog" aria-label={`Confirmar bloqueio de ${c.name}`}>
                <p className="font-semibold text-[var(--text)]">
                  Bloquear a {c.name}? Ela perde o acesso ao painel e o agente para de atender.
                </p>
                <div className="mt-3 flex gap-2">
                  <button
                    type="button"
                    className={btnDanger}
                    disabled={setStatus.isPending}
                    onClick={() => setStatus.mutate({ clinicId: c.id, status: "bloqueada" })}
                  >
                    Sim, bloquear
                  </button>
                  <button type="button" className={btnGhost} onClick={() => setConfirmBlockId(null)}>
                    Cancelar
                  </button>
                </div>
              </div>
            ) : confirmDeleteId === c.id ? (
              <div className="mt-4 rounded-2xl border border-[var(--danger)] p-4" role="alertdialog" aria-label={`Confirmar exclusão de ${c.name}`}>
                <p className="font-semibold text-[var(--text)]">
                  Excluir a {c.name} e todos os dados dela? Isso não tem volta.
                </p>
                <div className="mt-3 flex gap-2">
                  <button
                    type="button"
                    className={btnDanger}
                    disabled={remove.isPending}
                    onClick={() => remove.mutate(c.id)}
                  >
                    Sim, excluir tudo
                  </button>
                  <button type="button" className={btnGhost} onClick={() => setConfirmDeleteId(null)}>
                    Cancelar
                  </button>
                </div>
              </div>
            ) : (
              <div className="mt-4 flex flex-wrap gap-2">
                <button type="button" className={btnPrimary} onClick={() => onOpenClinic(c.id)}>
                  Abrir painel <ChevronRight size={16} aria-hidden />
                </button>
                <button type="button" className={btnGhost} onClick={() => setBillingId(billingId === c.id ? null : c.id)}>
                  <Settings2 size={16} aria-hidden /> Plano e cobrança
                </button>
                {c.status !== "ativa" && (
                  <button
                    type="button"
                    className={btnGhost}
                    disabled={setStatus.isPending}
                    onClick={() => setStatus.mutate({ clinicId: c.id, status: "ativa" })}
                  >
                    <Unlock size={16} aria-hidden /> Ativar
                  </button>
                )}
                {c.status === "trial" && (
                  <span className="inline-flex items-center px-1 text-sm font-semibold text-[var(--dim)]">
                    em período de teste
                  </span>
                )}
                {c.status !== "bloqueada" && (
                  <button type="button" className={btnGhost} onClick={() => setConfirmBlockId(c.id)}>
                    <Lock size={16} aria-hidden /> Bloquear
                  </button>
                )}
                <button
                  type="button"
                  className="inline-flex items-center gap-2 rounded-xl px-3 py-2 font-semibold text-[var(--danger)]"
                  onClick={() => setConfirmDeleteId(c.id)}
                  aria-label={`Excluir ${c.name}`}
                >
                  <Trash2 size={16} aria-hidden /> Excluir
                </button>
              </div>
            )}
            {billingId === c.id && <BillingForm clinic={c} onDone={() => setBillingId(null)} />}
          </article>
        ))}
      </div>
    </main>
  );
}

/* ------------------------------------------------------- painel da clínica */

type PanelTab =
  | "visao"
  | "whatsapp"
  | "agenda"
  | "pacientes"
  | "catalogo"
  | "faturamento"
  | "reativacao"
  | "captacao"
  | "lembretes"
  | "agente"
  | "config"
  | "perfil"
  | "suporte";


function usePanelInvalidate(clinicId: number) {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: ["clinic-panel", clinicId] });
    void queryClient.invalidateQueries({ queryKey: ["clinics"] });
  };
}

function Overview({
  panel,
  go,
}: {
  panel: Panel;
  go: (tab: PanelTab) => void;
}) {
  const now = Date.now();
  const monthPrefix = todayStr().slice(0, 7);
  const activePatients = panel.patients.filter((p) => p.status === "ativo");
  const inactivePatients = panel.patients.filter((p) => p.status === "inativo");
  const revenueTotal = panel.revenue.reduce((s, r) => s + r.amountCents, 0);
  const revenueMonth = panel.revenue
    .filter((r) => r.paidOn.startsWith(monthPrefix))
    .reduce((s, r) => s + r.amountCents, 0);
  const activePlans = panel.plans.filter((p) => p.active);
  const inactivePlans = panel.plans.filter((p) => !p.active);
  const upcoming = panel.appointments.filter(
    (a) =>
      new Date(a.startsAt).getTime() >= now &&
      a.status !== "cancelado" &&
      a.status !== "concluido",
  );
  const pendingReminders = panel.reminders.filter((r) => r.status === "pendente");
  const whatsappConnected = panel.clinic.whatsappConnected;
  const cards: Array<{
    tab: PanelTab;
    icon: typeof Users;
    label: string;
    value: string;
    sub: string;
    alert?: boolean;
  }> = [
    { tab: "pacientes", icon: Users, label: "Clientes ativos", value: String(activePatients.length), sub: `${panel.patients.length} cadastrados no total` },
    { tab: "reativacao", icon: UserRoundPlus, label: "Inativos p/ retorno", value: String(inactivePatients.length), sub: "o agente chama de volta", alert: inactivePatients.length > 0 },
    { tab: "faturamento", icon: PiggyBank, label: "Faturamento total", value: brl(revenueTotal), sub: `${brl(revenueMonth)} neste mês` },
    { tab: "catalogo", icon: Sparkles, label: "Planos ativos", value: String(activePlans.length), sub: `${inactivePlans.length} inativos` },
    { tab: "agenda", icon: CalendarClock, label: "Consultas futuras", value: String(upcoming.length), sub: "agendadas e confirmadas" },
    { tab: "lembretes", icon: BellRing, label: "Lembretes pendentes", value: String(pendingReminders.length), sub: "de 1 dia e de 1 hora antes", alert: pendingReminders.length > 0 },
  ];
  const todayLabel = new Date().toLocaleDateString("pt-BR", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  const todayKey = todayStr();
  const pad2 = (n: number) => String(n).padStart(2, "0");
  const todays = panel.appointments.filter((a) => {
    const d = new Date(a.startsAt);
    const key = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    return key === todayKey && a.status !== "cancelado" && a.status !== "concluido";
  });
  const nextAppt = upcoming[0];
  const timeOf = (iso: string) =>
    new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  return (
    <div>
      <div className="mb-5">
        <h2 className="font-display text-xl font-extrabold text-[var(--text)] md:text-2xl">
          Dashboard — visão geral
        </h2>
        <p className="mt-0.5 capitalize text-[var(--dim)]">{todayLabel}</p>
      </div>
      {panel.clinic.trialExpired ? (
        <section className="mb-5 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--danger)]">
          <h3 className="font-display text-lg font-bold text-[var(--text)]">
            Seu teste grátis terminou
          </h3>
          <p className="mt-1 leading-relaxed text-[var(--dim)]">
            O atendimento automático está pausado. Para continuar usando a MS,
            assine em <strong className="text-[var(--text)]">Perfil → Assinatura</strong>.
          </p>
          <button type="button" className={`${btnPrimary} mt-4`} onClick={() => go("perfil")}>
            Assinar agora <ArrowRight size={17} aria-hidden />
          </button>
        </section>
      ) : panel.clinic.status === "trial" && panel.clinic.trialDaysLeft !== null ? (
        <section className="mb-5 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--accent)]">
          <h3 className="font-display text-lg font-bold text-[var(--text)]">
            Teste grátis: {panel.clinic.trialDaysLeft === 1 ? "falta 1 dia" : `faltam ${panel.clinic.trialDaysLeft} dias`}
          </h3>
          <p className="mt-1 leading-relaxed text-[var(--dim)]">
            Você está usando a MS com acesso completo no teste grátis. Para
            não pausar o atendimento, assine em{" "}
            <strong className="text-[var(--text)]">Perfil → Assinatura</strong> antes do fim do teste.
          </p>
        </section>
      ) : null}
      {!whatsappConnected ? (
        <section className="mb-5 rounded-3xl border-2 border-dashed border-[var(--accent)] bg-[var(--surface)] p-5">
          <div className="flex flex-wrap items-start gap-4">
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl ms-purple-gradient text-white">
              <MessageCircle size={24} aria-hidden />
            </span>
            <div className="min-w-56 flex-1">
              <h3 className="font-display text-lg font-bold text-[var(--text)]">
                WhatsApp ainda não conectado
              </h3>
              <p className="mt-1 leading-relaxed text-[var(--dim)]">
                O número de WhatsApp desta clínica é conectado pela equipe da
                MS. Assim que estiver conectado, a MS gerencia o atendimento
                automático desta clínica: respostas, agendamentos, lembretes e
                retornos — só com os pacientes, serviços e regras dela.
              </p>
            </div>
            <button type="button" className={btnPrimary} onClick={() => go("whatsapp")}>
              Ver WhatsApp <ArrowRight size={17} aria-hidden />
            </button>
          </div>
        </section>
      ) : (
        <section className="mb-5 flex flex-wrap items-center gap-3 rounded-3xl bg-[var(--surface)] p-4 ring-1 ring-[var(--accent)]">
          <span className="flex h-10 w-10 items-center justify-center rounded-full ms-purple-gradient text-white">
            <MessageCircle size={20} aria-hidden />
          </span>
          <div className="min-w-48 flex-1">
            <p className="font-bold text-[var(--text)]">
              WhatsApp conectado{panel.clinic.whatsappNumber ? ` · ${panel.clinic.whatsappNumber}` : ""}
            </p>
            <p className="text-sm text-[var(--dim)]">
              A MS gerencia o atendimento automático só desta clínica, com os dados dela.
            </p>
          </div>
          <button type="button" className={btnGhost} onClick={() => go("whatsapp")}>
            Ver conexão
          </button>
        </section>
      )}
      <div className="mb-5 grid gap-3 sm:grid-cols-2">
        <div className="rounded-3xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
          <p className="flex items-center gap-2 text-sm font-bold text-[var(--dim)]">
            <CalendarClock size={16} aria-hidden className="text-[var(--accent)]" />
            Consultas de hoje
          </p>
          <p className="font-display mt-1.5 text-2xl font-extrabold text-[var(--text)]">
            {todays.length}
          </p>
          <p className="text-sm text-[var(--dim)]">
            {todays.length > 0 && todays[0]
              ? `Primeira às ${timeOf(todays[0].startsAt)} · ${todays[0].patientName}`
              : "Nenhuma consulta marcada para hoje."}
          </p>
        </div>
        <button
          type="button"
          onClick={() => go("agenda")}
          className="rounded-3xl bg-[var(--surface)] p-4 text-left ring-1 ring-[var(--border)] transition hover:ring-[var(--accent)]"
        >
          <p className="flex items-center gap-2 text-sm font-bold text-[var(--dim)]">
            <Clock3 size={16} aria-hidden className="text-[var(--accent)]" />
            Próxima consulta
          </p>
          {nextAppt ? (
            <>
              <p className="font-display mt-1.5 text-2xl font-extrabold text-[var(--text)]">
                {timeOf(nextAppt.startsAt)}
              </p>
              <p className="text-sm text-[var(--dim)]">
                {fmtDateTime(nextAppt.startsAt)} · {nextAppt.patientName}
                {nextAppt.serviceName ? ` · ${nextAppt.serviceName}` : ""}
              </p>
            </>
          ) : (
            <>
              <p className="font-display mt-1.5 text-2xl font-extrabold text-[var(--text)]">—</p>
              <p className="text-sm text-[var(--dim)]">Nenhuma consulta futura. Toque para agendar.</p>
            </>
          )}
        </button>
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        {cards.map((c) => (
          <button
            key={c.label}
            type="button"
            onClick={() => go(c.tab)}
            className={`rounded-3xl p-4 text-left shadow-sm ring-1 transition hover:ring-[var(--accent)] ${
              c.alert
                ? "bg-amber-950/40 ring-amber-500/50"
                : "bg-[var(--surface)] ring-[var(--border)]"
            }`}
          >
            <c.icon size={20} className="text-[var(--accent)]" aria-hidden />
            <p className="font-display mt-2 text-2xl font-extrabold text-[var(--text)]">{c.value}</p>
            <p className="font-bold text-[var(--text)]">{c.label}</p>
            <p className="text-sm text-[var(--dim)]">{c.sub}</p>
          </button>
        ))}
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <section>
          <h3 className="font-display text-lg font-bold text-[var(--text)]">Próximas consultas</h3>
          <div className="mt-3 space-y-2">
            {upcoming.slice(0, 5).map((a) => (
              <div key={a.id} className="flex items-center justify-between gap-3 rounded-2xl bg-[var(--surface)] px-4 py-3 ring-1 ring-[var(--border)]">
                <div>
                  <p className="font-bold text-[var(--text)]">{a.patientName}</p>
                  <p className="text-sm text-[var(--dim)]">
                    {fmtDateTime(a.startsAt)}{a.serviceName ? ` · ${a.serviceName}` : ""}
                  </p>
                </div>
                <StatusBadge status={a.status} />
              </div>
            ))}
            {upcoming.length === 0 && <EmptyNote>Nenhuma consulta futura. Agende a primeira na aba Agenda.</EmptyNote>}
          </div>
        </section>
        <section>
          <h3 className="font-display text-lg font-bold text-[var(--text)]">Clientes para retorno</h3>
          <div className="mt-3 space-y-2">
            {inactivePatients.slice(0, 5).map((p) => (
              <div key={p.id} className="flex items-center justify-between gap-3 rounded-2xl bg-[var(--surface)] px-4 py-3 ring-1 ring-[var(--border)]">
                <div>
                  <p className="font-bold text-[var(--text)]">{p.name}</p>
                  <p className="text-sm text-[var(--dim)]">
                    Última visita: {p.lastVisit ? fmtDateBR(p.lastVisit) : "não registrada"}
                  </p>
                </div>
                <button type="button" className={btnGhost} onClick={() => go("reativacao")}>
                  Chamar de volta
                </button>
              </div>
            ))}
            {inactivePatients.length === 0 && <EmptyNote>Nenhum cliente inativo. Quando alguém ficar sem voltar, ele aparece aqui.</EmptyNote>}
          </div>
        </section>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------- agenda */

function AgendaTab({ panel, clinicId }: { panel: Panel; clinicId: number }) {
  const invalidate = usePanelInvalidate(clinicId);
  const [patientId, setPatientId] = useState("");
  const [serviceId, setServiceId] = useState("");
  const [startsAt, setStartsAt] = useState(defaultLocalInput());
  const [notes, setNotes] = useState("");
  const [error, setError] = useState("");
  const save = useMutation({
    mutationFn: () =>
      api.saveAppointment({
        clinicId,
        patientId: Number(patientId),
        serviceId: serviceId ? Number(serviceId) : null,
        startsAt: new Date(startsAt).toISOString(),
        notes,
      }),
    onSuccess: () => {
      setNotes("");
      setError("");
      invalidate();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Não foi possível agendar."),
  });
  const setStatus = useMutation({
    mutationFn: (args: { id: number; status: PanelAppointment["status"] }) =>
      api.setAppointmentStatus({ clinicId, ...args }),
    onSuccess: invalidate,
  });
  const remove = useMutation({
    mutationFn: (id: number) => api.deleteAppointment({ clinicId, id }),
    onSuccess: invalidate,
  });
  const now = Date.now();
  const upcoming = panel.appointments.filter((a) => new Date(a.startsAt).getTime() >= now);
  const past = panel.appointments.filter((a) => new Date(a.startsAt).getTime() < now).reverse();

  const renderRow = (a: PanelAppointment) => (
    <div key={a.id} className="rounded-2xl bg-[var(--surface)] px-4 py-3 ring-1 ring-[var(--border)]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-bold text-[var(--text)]">{a.patientName}</p>
          <p className="text-sm text-[var(--dim)]">
            {fmtDateTime(a.startsAt)}
            {a.serviceName ? ` · ${a.serviceName}` : ""}
            {a.notes ? ` · ${a.notes}` : ""}
          </p>
        </div>
        <StatusBadge status={a.status} />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor={`status-${a.id}`}>Mudar status da consulta de {a.patientName}</label>
        <select
          id={`status-${a.id}`}
          className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-sm font-semibold text-[var(--text)]"
          value={a.status}
          onChange={(e) =>
            setStatus.mutate({ id: a.id, status: e.target.value as PanelAppointment["status"] })
          }
        >
          <option value="agendado">Agendada</option>
          <option value="confirmado">Confirmada</option>
          <option value="concluido">Concluída</option>
          <option value="cancelado">Cancelada</option>
          <option value="faltou">Faltou</option>
        </select>
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-sm font-semibold text-[var(--danger)]"
          onClick={() => remove.mutate(a.id)}
          aria-label={`Excluir consulta de ${a.patientName}`}
        >
          <Trash2 size={15} aria-hidden /> Excluir
        </button>
      </div>
    </div>
  );

  return (
    <div className="space-y-6">
      <form
        className="rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)]"
        onSubmit={(e) => {
          e.preventDefault();
          if (!patientId) {
            setError("Escolha o paciente da consulta.");
            return;
          }
          save.mutate();
        }}
      >
        <h3 className="font-display flex items-center gap-2 text-lg font-bold text-[var(--text)]">
          <CalendarPlus size={20} className="text-[var(--accent)]" aria-hidden /> Nova consulta
        </h3>
        {panel.patients.length === 0 ? (
          <p className="mt-3 text-sm text-[var(--dim)]">
            Cadastre um paciente primeiro, na aba Pacientes, para poder agendar.
          </p>
        ) : (
          <>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <Field label="Paciente">
                <select className={inputCls} value={patientId} onChange={(e) => setPatientId(e.target.value)} aria-label="Paciente da consulta">
                  <option value="">Escolher…</option>
                  {panel.patients.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </Field>
              <Field label="Serviço (opcional)">
                <select className={inputCls} value={serviceId} onChange={(e) => setServiceId(e.target.value)} aria-label="Serviço da consulta">
                  <option value="">Sem serviço definido</option>
                  {panel.services.map((s) => (
                    <option key={s.id} value={s.id}>{s.name} — {brl(s.priceCents)}</option>
                  ))}
                </select>
              </Field>
              <Field label="Data e hora">
                <input type="datetime-local" className={inputCls} value={startsAt} onChange={(e) => setStartsAt(e.target.value)} aria-label="Data e hora da consulta" />
              </Field>
              <Field label="Observação (opcional)">
                <input {...FIELDS.saveAppointment.notes} className={inputCls} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Ex.: trazer exames" />
              </Field>
            </div>
            {error && <p role="alert" className="mt-3 text-sm font-semibold text-[var(--danger)]">{error}</p>}
            <button type="submit" className={`${btnPrimary} mt-4`} disabled={save.isPending}>
              {save.isPending ? "Agendando…" : "Agendar consulta"}
            </button>
          </>
        )}
      </form>

      <section>
        <h3 className="font-display text-lg font-bold text-[var(--text)]">Próximas</h3>
        <div className="mt-3 space-y-2">
          {upcoming.map(renderRow)}
          {upcoming.length === 0 && <EmptyNote>Nenhuma consulta futura agendada.</EmptyNote>}
        </div>
      </section>
      {past.length > 0 && (
        <section>
          <h3 className="font-display text-lg font-bold text-[var(--text)]">Anteriores</h3>
          <div className="mt-3 space-y-2">{past.map(renderRow)}</div>
        </section>
      )}
    </div>
  );
}

/* ------------------------------------------------------------ pacientes */

function PatientForm({
  clinicId,
  plans,
  patient,
  onDone,
}: {
  clinicId: number;
  plans: PanelPlan[];
  patient: PanelPatient | null;
  onDone: () => void;
}) {
  const invalidate = usePanelInvalidate(clinicId);
  const [name, setName] = useState(patient?.name ?? "");
  const [phone, setPhone] = useState(patient?.phone ?? "");
  const [status, setStatus] = useState<"ativo" | "inativo">(patient?.status ?? "ativo");
  const [lastVisit, setLastVisit] = useState(patient?.lastVisit ?? "");
  const [planId, setPlanId] = useState(patient?.planId ? String(patient.planId) : "");
  const [notes, setNotes] = useState(patient?.notes ?? "");
  const [error, setError] = useState("");
  const save = useMutation({
    mutationFn: () =>
      api.savePatient({
        clinicId,
        id: patient?.id,
        name,
        phone,
        status,
        lastVisit,
        planId: planId ? Number(planId) : null,
        notes,
      }),
    onSuccess: () => {
      invalidate();
      onDone();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Não foi possível salvar o paciente."),
  });
  return (
    <form
      className="rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)]"
      onSubmit={(e) => {
        e.preventDefault();
        if (!name.trim()) {
          setError("Informe o nome do paciente.");
          return;
        }
        save.mutate();
      }}
    >
      <h3 className="font-display text-lg font-bold text-[var(--text)]">
        {patient ? `Editar ${patient.name}` : "Novo paciente"}
      </h3>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <Field label="Nome *">
          <input {...FIELDS.savePatient.name} className={inputCls} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Telefone / WhatsApp">
          <input {...FIELDS.savePatient.phone} className={inputCls} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="(00) 90000-0000" />
        </Field>
        <Field label="Situação">
          <select className={inputCls} value={status} onChange={(e) => setStatus(e.target.value as "ativo" | "inativo")} aria-label="Situação do paciente">
            <option value="ativo">Ativo</option>
            <option value="inativo">Inativo (sem voltar)</option>
          </select>
        </Field>
        <Field label="Última visita">
          <input type="date" className={inputCls} value={lastVisit} onChange={(e) => setLastVisit(e.target.value)} aria-label="Data da última visita" />
        </Field>
        <Field label="Plano do paciente">
          <select className={inputCls} value={planId} onChange={(e) => setPlanId(e.target.value)} aria-label="Plano do paciente">
            <option value="">Sem plano</option>
            {plans.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </Field>
        <Field label="Observações">
          <input {...FIELDS.savePatient.notes} className={inputCls} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Ex.: prefere atendimento à tarde" />
        </Field>
      </div>
      {error && <p role="alert" className="mt-3 text-sm font-semibold text-[var(--danger)]">{error}</p>}
      <div className="mt-4 flex gap-2">
        <button type="submit" className={btnPrimary} disabled={save.isPending}>
          {save.isPending ? "Salvando…" : "Salvar paciente"}
        </button>
        <button type="button" className={btnGhost} onClick={onDone}>Cancelar</button>
      </div>
    </form>
  );
}

function PatientsTab({
  panel,
  clinicId,
  onReactivate,
}: {
  panel: Panel;
  clinicId: number;
  onReactivate: (patientId: number) => void;
}) {
  const invalidate = usePanelInvalidate(clinicId);
  const [editing, setEditing] = useState<PanelPatient | null>(null);
  const [adding, setAdding] = useState(false);
  const [search, setSearch] = useState("");
  const remove = useMutation({
    mutationFn: (id: number) => api.deletePatient({ clinicId, id }),
    onSuccess: invalidate,
  });
  const planName = new Map(panel.plans.map((p) => [p.id, p.name]));
  const visible = panel.patients.filter((p) =>
    p.name.toLowerCase().includes(search.trim().toLowerCase()),
  );
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-52 flex-1">
          <label className="sr-only" htmlFor="busca-paciente">Buscar paciente</label>
          <input
            id="busca-paciente"
            className={inputCls}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar paciente pelo nome…"
          />
        </div>
        <button
          type="button"
          className={btnPrimary}
          onClick={() => {
            setAdding(true);
            setEditing(null);
          }}
        >
          <Plus size={17} aria-hidden /> Novo paciente
        </button>
      </div>
      {(adding || editing) && (
        <PatientForm
          clinicId={clinicId}
          plans={panel.plans}
          patient={editing}
          onDone={() => {
            setAdding(false);
            setEditing(null);
          }}
        />
      )}
      <div className="space-y-2">
        {visible.map((p) => (
          <div key={p.id} className="rounded-2xl bg-[var(--surface)] px-4 py-3 ring-1 ring-[var(--border)]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-bold text-[var(--text)]">{p.name}</p>
                <p className="text-sm text-[var(--dim)]">
                  {p.phone || "sem telefone"}
                  {p.lastVisit ? ` · última visita ${fmtDateBR(p.lastVisit)}` : ""}
                  {p.planId ? ` · plano ${planName.get(p.planId) ?? ""}` : ""}
                  {p.notes ? ` · ${p.notes}` : ""}
                </p>
              </div>
              <StatusBadge status={p.status} />
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                className={btnGhost}
                onClick={() => {
                  setEditing(p);
                  setAdding(false);
                }}
              >
                <Pencil size={15} aria-hidden /> Editar
              </button>
              {p.status === "inativo" && (
                <button type="button" className={btnGhost} onClick={() => onReactivate(p.id)}>
                  <Send size={15} aria-hidden /> Preparar retorno
                </button>
              )}
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded-xl px-3 py-2 font-semibold text-[var(--danger)]"
                onClick={() => remove.mutate(p.id)}
                aria-label={`Excluir ${p.name}`}
              >
                <Trash2 size={15} aria-hidden /> Excluir
              </button>
            </div>
          </div>
        ))}
        {visible.length === 0 && (
          <EmptyNote>
            {panel.patients.length === 0
              ? "Nenhum paciente cadastrado ainda. Cadastre o primeiro para o agente poder atender e chamar de volta."
              : "Nenhum paciente com esse nome."}
          </EmptyNote>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------- serviços e planos */

function ServiceForm({
  clinicId,
  service,
  onDone,
}: {
  clinicId: number;
  service: PanelService | null;
  onDone: () => void;
}) {
  const invalidate = usePanelInvalidate(clinicId);
  const [name, setName] = useState(service?.name ?? "");
  const [price, setPrice] = useState(service ? centsToInput(service.priceCents) : "");
  const [duration, setDuration] = useState(service ? String(service.durationMin) : "30");
  const [description, setDescription] = useState(service?.description ?? "");
  const [active, setActive] = useState(service?.active ?? true);
  const [error, setError] = useState("");
  const save = useMutation({
    mutationFn: () =>
      api.saveService({
        clinicId,
        id: service?.id,
        name,
        priceCents: inputToCents(price),
        durationMin: Math.max(5, Number(duration) || 30),
        description,
        active,
      }),
    onSuccess: () => {
      invalidate();
      onDone();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Não foi possível salvar o serviço."),
  });
  return (
    <form
      className="rounded-2xl bg-[var(--surface-2)] p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!name.trim()) {
          setError("Informe o nome do serviço.");
          return;
        }
        save.mutate();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Nome do serviço *">
          <input {...FIELDS.saveService.name} className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Limpeza" />
        </Field>
        <Field label="Preço (R$)">
          <input className={inputCls} value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" placeholder="150,00" />
        </Field>
        <Field label="Duração (minutos)">
          <input type="number" min={5} max={1440} className={inputCls} value={duration} onChange={(e) => setDuration(e.target.value)} aria-label="Duração em minutos" />
        </Field>
        <Field label="Descrição (opcional)">
          <input {...FIELDS.saveService.description} className={inputCls} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Ex.: inclui polimento" />
        </Field>
      </div>
      <label className="mt-3 flex min-h-9 cursor-pointer items-center gap-3 font-semibold text-[var(--text)]">
        <input type="checkbox" className="h-5 w-5 accent-[#7c3aed]" checked={active} onChange={(e) => setActive(e.target.checked)} />
        Serviço ativo — o agente pode oferecer e informar o preço
      </label>
      {error && <p role="alert" className="mt-2 text-sm font-semibold text-[var(--danger)]">{error}</p>}
      <div className="mt-3 flex gap-2">
        <button type="submit" className={btnPrimary} disabled={save.isPending}>Salvar serviço</button>
        <button type="button" className={btnGhost} onClick={onDone}>Cancelar</button>
      </div>
    </form>
  );
}

function PlanForm({
  clinicId,
  plan,
  onDone,
}: {
  clinicId: number;
  plan: PanelPlan | null;
  onDone: () => void;
}) {
  const invalidate = usePanelInvalidate(clinicId);
  const [name, setName] = useState(plan?.name ?? "");
  const [price, setPrice] = useState(plan ? centsToInput(plan.priceCents) : "");
  const [description, setDescription] = useState(plan?.description ?? "");
  const [active, setActive] = useState(plan?.active ?? true);
  const [error, setError] = useState("");
  const save = useMutation({
    mutationFn: () =>
      api.savePlan({
        clinicId,
        id: plan?.id,
        name,
        priceCents: inputToCents(price),
        description,
        active,
      }),
    onSuccess: () => {
      invalidate();
      onDone();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Não foi possível salvar o plano."),
  });
  return (
    <form
      className="rounded-2xl bg-[var(--surface-2)] p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!name.trim()) {
          setError("Informe o nome do plano.");
          return;
        }
        save.mutate();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Nome do plano *">
          <input {...FIELDS.savePlan.name} className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Plano Sorriso Anual" />
        </Field>
        <Field label="Valor (R$)">
          <input className={inputCls} value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" placeholder="49,90" />
        </Field>
        <div className="sm:col-span-2">
          <Field label="O que o plano inclui">
            <input {...FIELDS.savePlan.description} className={inputCls} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Ex.: 2 limpezas e avaliação por ano" />
          </Field>
        </div>
      </div>
      <label className="mt-3 flex min-h-9 cursor-pointer items-center gap-3 font-semibold text-[var(--text)]">
        <input type="checkbox" className="h-5 w-5 accent-[#7c3aed]" checked={active} onChange={(e) => setActive(e.target.checked)} />
        Plano ativo — o agente pode oferecer aos pacientes
      </label>
      {error && <p role="alert" className="mt-2 text-sm font-semibold text-[var(--danger)]">{error}</p>}
      <div className="mt-3 flex gap-2">
        <button type="submit" className={btnPrimary} disabled={save.isPending}>Salvar plano</button>
        <button type="button" className={btnGhost} onClick={onDone}>Cancelar</button>
      </div>
    </form>
  );
}

function CatalogTab({ panel, clinicId }: { panel: Panel; clinicId: number }) {
  const invalidate = usePanelInvalidate(clinicId);
  const [editingService, setEditingService] = useState<PanelService | null>(null);
  const [addingService, setAddingService] = useState(false);
  const [editingPlan, setEditingPlan] = useState<PanelPlan | null>(null);
  const [addingPlan, setAddingPlan] = useState(false);
  const delService = useMutation({
    mutationFn: (id: number) => api.deleteService({ clinicId, id }),
    onSuccess: invalidate,
  });
  const delPlan = useMutation({
    mutationFn: (id: number) => api.deletePlan({ clinicId, id }),
    onSuccess: invalidate,
  });
  return (
    <div className="space-y-8">
      <section>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-display text-lg font-bold text-[var(--text)]">Serviços e preços</h3>
          <button type="button" className={btnPrimary} onClick={() => { setAddingService(true); setEditingService(null); }}>
            <Plus size={17} aria-hidden /> Novo serviço
          </button>
        </div>
        <p className="mt-1 text-sm text-[var(--dim)]">
          É daqui que o agente tira os preços. Serviço inativo não é oferecido nem tem o preço informado.
        </p>
        <div className="mt-3 space-y-2">
          {(addingService || editingService) && (
            <ServiceForm
              clinicId={clinicId}
              service={editingService}
              onDone={() => { setAddingService(false); setEditingService(null); }}
            />
          )}
          {panel.services.map((s) => (
            <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-[var(--surface)] px-4 py-3 ring-1 ring-[var(--border)]">
              <div>
                <p className="font-bold text-[var(--text)]">
                  {s.name} · {brl(s.priceCents)}
                  <span className="ml-2 text-sm font-semibold text-[var(--dim)]">{s.durationMin} min</span>
                </p>
                {s.description && <p className="text-sm text-[var(--dim)]">{s.description}</p>}
              </div>
              <div className="flex items-center gap-2">
                <StatusBadge status={s.active ? "ativo" : "inativo"} />
                <button type="button" className={btnGhost} onClick={() => { setEditingService(s); setAddingService(false); }} aria-label={`Editar ${s.name}`}>
                  <Pencil size={15} aria-hidden />
                </button>
                <button type="button" className="inline-flex items-center rounded-xl px-2 py-2 font-semibold text-[var(--danger)]" onClick={() => delService.mutate(s.id)} aria-label={`Excluir ${s.name}`}>
                  <Trash2 size={15} aria-hidden />
                </button>
              </div>
            </div>
          ))}
          {panel.services.length === 0 && !addingService && (
            <EmptyNote>Nenhum serviço cadastrado. Sem serviços, o agente não consegue informar preços.</EmptyNote>
          )}
        </div>
      </section>

      <section>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-display text-lg font-bold text-[var(--text)]">Planos da clínica</h3>
          <button type="button" className={btnPrimary} onClick={() => { setAddingPlan(true); setEditingPlan(null); }}>
            <Plus size={17} aria-hidden /> Novo plano
          </button>
        </div>
        <div className="mt-3 space-y-2">
          {(addingPlan || editingPlan) && (
            <PlanForm
              clinicId={clinicId}
              plan={editingPlan}
              onDone={() => { setAddingPlan(false); setEditingPlan(null); }}
            />
          )}
          {panel.plans.map((p) => (
            <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-[var(--surface)] px-4 py-3 ring-1 ring-[var(--border)]">
              <div>
                <p className="font-bold text-[var(--text)]">
                  {p.name} · {brl(p.priceCents)}
                  <span className="ml-2 text-sm font-semibold text-[var(--dim)]">{p.patientsCount} paciente(s) neste plano</span>
                </p>
                {p.description && <p className="text-sm text-[var(--dim)]">{p.description}</p>}
              </div>
              <div className="flex items-center gap-2">
                <StatusBadge status={p.active ? "ativo" : "inativo"} />
                <button type="button" className={btnGhost} onClick={() => { setEditingPlan(p); setAddingPlan(false); }} aria-label={`Editar ${p.name}`}>
                  <Pencil size={15} aria-hidden />
                </button>
                <button type="button" className="inline-flex items-center rounded-xl px-2 py-2 font-semibold text-[var(--danger)]" onClick={() => delPlan.mutate(p.id)} aria-label={`Excluir ${p.name}`}>
                  <Trash2 size={15} aria-hidden />
                </button>
              </div>
            </div>
          ))}
          {panel.plans.length === 0 && !addingPlan && (
            <EmptyNote>Nenhum plano cadastrado. Se a clínica trabalha com planos, cadastre aqui para o agente oferecer.</EmptyNote>
          )}
        </div>
      </section>
    </div>
  );
}

/* ---------------------------------------------------------- faturamento */

function RevenueTab({ panel, clinicId }: { panel: Panel; clinicId: number }) {
  const invalidate = usePanelInvalidate(clinicId);
  const [description, setDescription] = useState("");
  const [amount, setAmount] = useState("");
  const [paidOn, setPaidOn] = useState(todayStr());
  const [category, setCategory] = useState("");
  const [error, setError] = useState("");
  const add = useMutation({
    mutationFn: () =>
      api.addRevenue({
        clinicId,
        description,
        amountCents: inputToCents(amount),
        paidOn,
        category,
      }),
    onSuccess: () => {
      setDescription("");
      setAmount("");
      setCategory("");
      setError("");
      invalidate();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Não foi possível lançar."),
  });
  const remove = useMutation({
    mutationFn: (id: number) => api.deleteRevenue({ clinicId, id }),
    onSuccess: invalidate,
  });
  const total = panel.revenue.reduce((s, r) => s + r.amountCents, 0);
  const monthPrefix = todayStr().slice(0, 7);
  const monthTotal = panel.revenue
    .filter((r) => r.paidOn.startsWith(monthPrefix))
    .reduce((s, r) => s + r.amountCents, 0);
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-3xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
          <p className="text-sm font-semibold text-[var(--dim)]">Faturamento deste mês</p>
          <p className="font-display mt-1 text-2xl font-extrabold text-[var(--text)]">{brl(monthTotal)}</p>
        </div>
        <div className="rounded-3xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
          <p className="text-sm font-semibold text-[var(--dim)]">Faturamento total lançado</p>
          <p className="font-display mt-1 text-2xl font-extrabold text-[var(--text)]">{brl(total)}</p>
        </div>
      </div>
      <form
        className="rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)]"
        onSubmit={(e) => {
          e.preventDefault();
          if (!description.trim()) {
            setError("Descreva o recebimento.");
            return;
          }
          if (inputToCents(amount) <= 0) {
            setError("Informe o valor recebido.");
            return;
          }
          add.mutate();
        }}
      >
        <h3 className="font-display text-lg font-bold text-[var(--text)]">Lançar recebimento</h3>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <Field label="Descrição *">
            <input {...FIELDS.addRevenue.description} className={inputCls} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Ex.: Limpeza — paciente Ana" />
          </Field>
          <Field label="Valor (R$) *">
            <input className={inputCls} value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="150,00" />
          </Field>
          <Field label="Data do recebimento">
            <input type="date" className={inputCls} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} aria-label="Data do recebimento" />
          </Field>
          <Field label="Categoria (opcional)">
            <input {...FIELDS.addRevenue.category} className={inputCls} value={category} onChange={(e) => setCategory(e.target.value)} placeholder="Ex.: particular, plano, convênio" />
          </Field>
        </div>
        {error && <p role="alert" className="mt-3 text-sm font-semibold text-[var(--danger)]">{error}</p>}
        <button type="submit" className={`${btnPrimary} mt-4`} disabled={add.isPending}>
          {add.isPending ? "Lançando…" : "Lançar no faturamento"}
        </button>
      </form>
      <div className="space-y-2">
        {panel.revenue.map((r) => (
          <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-[var(--surface)] px-4 py-3 ring-1 ring-[var(--border)]">
            <div>
              <p className="font-bold text-[var(--text)]">{r.description}</p>
              <p className="text-sm text-[var(--dim)]">
                {fmtDateBR(r.paidOn)}{r.category ? ` · ${r.category}` : ""}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <span className="font-display font-bold text-[var(--accent)]">{brl(r.amountCents)}</span>
              <button type="button" className="inline-flex items-center rounded-xl px-2 py-2 font-semibold text-[var(--danger)]" onClick={() => remove.mutate(r.id)} aria-label={`Excluir lançamento ${r.description}`}>
                <Trash2 size={15} aria-hidden />
              </button>
            </div>
          </div>
        ))}
        {panel.revenue.length === 0 && <EmptyNote>Nenhum recebimento lançado ainda.</EmptyNote>}
      </div>
    </div>
  );
}

/* ----------------------------------------------------------- reativação */

function OutreachTab({
  panel,
  clinicId,
  focusPatientId,
}: {
  panel: Panel;
  clinicId: number;
  focusPatientId: number | null;
}) {
  const invalidate = usePanelInvalidate(clinicId);
  const [selected, setSelected] = useState<number | null>(focusPatientId);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (focusPatientId) setSelected(focusPatientId);
  }, [focusPatientId]);
  const inactive = panel.patients.filter((p) => p.status === "inativo");
  const genDraft = useMutation({
    mutationFn: (patientId: number) => api.draftOutreach({ clinicId, patientId }),
    onSuccess: (res) => {
      setDraft(res.message);
      setError("");
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Não foi possível gerar a mensagem."),
  });
  const save = useMutation({
    mutationFn: () =>
      api.saveOutreach({ clinicId, patientId: selected as number, message: draft }),
    onSuccess: () => {
      setDraft("");
      setSelected(null);
      invalidate();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Não foi possível registrar o contato."),
  });
  const setStatus = useMutation({
    mutationFn: (args: { id: number; status: "pendente" | "enviado" | "respondido" | "agendado" }) =>
      api.setOutreachStatus({ clinicId, ...args }),
    onSuccess: invalidate,
  });
  return (
    <div className="space-y-6">
      <section>
        <h3 className="font-display text-lg font-bold text-[var(--text)]">Clientes inativos — chamar de volta</h3>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Escolha um cliente, gere a mensagem do agente, revise e registre na fila. Quando o WhatsApp da clínica estiver conectado, é desta fila que o agente envia.
        </p>
        <div className="mt-3 space-y-2">
          {inactive.map((p) => (
            <div
              key={p.id}
              className={`rounded-2xl px-4 py-3 ring-1 ${
                selected === p.id ? "bg-[var(--surface-2)] ring-[var(--accent)]" : "bg-[var(--surface)] ring-[var(--border)]"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-bold text-[var(--text)]">{p.name}</p>
                  <p className="text-sm text-[var(--dim)]">
                    {p.phone || "sem telefone"} · última visita: {p.lastVisit ? fmtDateBR(p.lastVisit) : "não registrada"}
                  </p>
                </div>
                <button
                  type="button"
                  className={btnPrimary}
                  disabled={genDraft.isPending}
                  onClick={() => {
                    setSelected(p.id);
                    genDraft.mutate(p.id);
                  }}
                >
                  <Sparkles size={16} aria-hidden />
                  {genDraft.isPending && selected === p.id ? "Gerando…" : "Gerar mensagem do agente"}
                </button>
              </div>
              {selected === p.id && draft && (
                <div className="mt-3">
                  <label className={labelCls} htmlFor="mensagem-retorno">Mensagem de retorno (revise antes de registrar)</label>
                  <textarea
                    {...FIELDS.saveOutreach.message}
                    id="mensagem-retorno"
                    className={`${inputCls} min-h-24`}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                  />
                  <div className="mt-2 flex gap-2">
                    <button
                      type="button"
                      className={btnPrimary}
                      disabled={save.isPending || !draft.trim()}
                      onClick={() => save.mutate()}
                    >
                      <Send size={16} aria-hidden /> Registrar na fila de contato
                    </button>
                    <button
                      type="button"
                      className={btnGhost}
                      onClick={() => {
                        setDraft("");
                        setSelected(null);
                      }}
                    >
                      Descartar
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))}
          {inactive.length === 0 && <EmptyNote>Nenhum cliente inativo no momento.</EmptyNote>}
        </div>
        {error && <p role="alert" className="mt-3 text-sm font-semibold text-[var(--danger)]">{error}</p>}
      </section>

      <section>
        <h3 className="font-display text-lg font-bold text-[var(--text)]">Fila de contato</h3>
        <div className="mt-3 space-y-2">
          {panel.outreach.map((o) => (
            <div key={o.id} className="rounded-2xl bg-[var(--surface)] px-4 py-3 ring-1 ring-[var(--border)]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-bold text-[var(--text)]">{o.patientName}</p>
                <StatusBadge status={o.status} />
              </div>
              <p className="mt-1 whitespace-pre-wrap text-sm text-[var(--dim)]">{o.message}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {o.status === "pendente" && (
                  <button type="button" className={btnGhost} onClick={() => setStatus.mutate({ id: o.id, status: "enviado" })}>
                    Marcar como enviado
                  </button>
                )}
                {o.status === "enviado" && (
                  <button type="button" className={btnGhost} onClick={() => setStatus.mutate({ id: o.id, status: "respondido" })}>
                    Paciente respondeu
                  </button>
                )}
                {(o.status === "enviado" || o.status === "respondido") && (
                  <button type="button" className={btnGhost} onClick={() => setStatus.mutate({ id: o.id, status: "agendado" })}>
                    Retorno agendado
                  </button>
                )}
              </div>
            </div>
          ))}
          {panel.outreach.length === 0 && <EmptyNote>Nenhum contato de retorno registrado ainda.</EmptyNote>}
        </div>
      </section>
    </div>
  );
}

/* ------------------------------------------------------------ lembretes */

const CAPTACAO_LABELS: Record<string, string> = {
  aguardando: "Aguardando contato",
  contatado: "Contatado",
  respondeu: "Respondeu",
  agendou: "Agendou",
  nao_quer: "Não quer receber",
};

function CaptacaoTab({ panel, clinicId }: { panel: Panel; clinicId: number }) {
  const invalidate = usePanelInvalidate(clinicId);
  const c = panel.clinic;
  const [listText, setListText] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [limite, setLimite] = useState(String(c.captacaoLimiteDia ?? 20));
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const onErr = (e: unknown) =>
    setError(e instanceof Error ? e.message : "Não foi possível concluir agora.");
  const importList = useMutation({
    mutationFn: () => api.importCaptacaoContacts({ clinicId, text: listText }),
    onSuccess: (r) => {
      setError("");
      setListText("");
      setMsg(
        `${r.added} contato(s) importado(s)` +
          (r.skipped ? `, ${r.skipped} já estava(m) na lista` : "") +
          (r.invalid.length ? `. Linhas sem número válido: ${r.invalid.join(" · ")}` : "."),
      );
      invalidate();
    },
    onError: onErr,
  });
  const addOne = useMutation({
    mutationFn: () => api.addCaptacaoContact({ clinicId, name, phone }),
    onSuccess: () => {
      setError("");
      setName("");
      setPhone("");
      setMsg("Contato adicionado à captação.");
      invalidate();
    },
    onError: onErr,
  });
  const config = useMutation({
    mutationFn: (args: { ativa?: boolean; limiteDia?: number }) =>
      api.setCaptacaoConfig({ clinicId, ...args }),
    onSuccess: (r) => {
      setError("");
      setMsg(
        r.ativa
          ? `Chamadas de captação ativadas (até ${r.limiteDia} por dia, em horário comercial).`
          : "Chamadas de captação pausadas.",
      );
      invalidate();
    },
    onError: onErr,
  });
  const run = useMutation({
    mutationFn: () => api.runCaptacao({ clinicId }),
    onSuccess: (r) => {
      setError("");
      setMsg(r.detail ?? `${r.sent} chamada(s) enviada(s) agora.`);
      invalidate();
    },
    onError: onErr,
  });
  const remove = useMutation({
    mutationFn: (id: number) => api.deleteCaptacaoContact({ clinicId, id }),
    onSuccess: () => invalidate(),
    onError: onErr,
  });
  const setStatus = useMutation({
    mutationFn: (args: { id: number; status: string }) =>
      api.setCaptacaoStatus({ clinicId, ...args }),
    onSuccess: () => invalidate(),
    onError: onErr,
  });
  const counts = panel.captacao.reduce<Record<string, number>>((acc, x) => {
    acc[x.status] = (acc[x.status] ?? 0) + 1;
    return acc;
  }, {});
  return (
    <div className="space-y-6">
      <section className="rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)]">
        <h2 className="font-display text-xl font-extrabold text-[var(--text)]">
          Captação de clientes
        </h2>
        <p className="mt-1 leading-relaxed text-[var(--dim)]">
          Importe contatos de quem já foi paciente e não compareceu mais. A
          agente chama pelo WhatsApp da clínica, conversa e agenda o retorno
          nos dias e horários de funcionamento. Só contatos importados por
          você, em horário comercial, com limite por dia — e para na hora se
          a pessoa pedir para não receber mais.
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button
            type="button"
            className={c.captacaoAtiva ? btnGhost : btnPrimary}
            disabled={config.isPending}
            onClick={() => config.mutate({ ativa: !c.captacaoAtiva })}
          >
            {c.captacaoAtiva ? "Pausar chamadas" : "Iniciar chamadas"}
          </button>
          <button
            type="button"
            className={btnGhost}
            disabled={run.isPending || !c.captacaoAtiva}
            onClick={() => run.mutate()}
          >
            {run.isPending ? "Chamando…" : "Chamar agora"}
          </button>
          <label className="flex items-center gap-2 text-sm font-semibold text-[var(--dim)]">
            Limite por dia
            <input
              className="w-20 rounded-xl bg-[var(--surface-2)] px-3 py-2 font-bold text-[var(--text)] ring-1 ring-[var(--border)]"
              inputMode="numeric"
              value={limite}
              onChange={(e) => setLimite(e.target.value.replace(/\D/g, ""))}
              onBlur={() => {
                const n = Number(limite);
                if (n >= 1 && n <= 200 && n !== c.captacaoLimiteDia) {
                  config.mutate({ limiteDia: n });
                }
              }}
            />
          </label>
          <span className="text-sm font-semibold text-[var(--dim)]">
            {c.captacaoAtiva ? "Chamadas ativadas" : "Chamadas pausadas"} ·{" "}
            {panel.captacao.length} contato(s)
          </span>
        </div>
        {msg && (
          <p role="status" className="mt-3 rounded-xl bg-[var(--surface-2)] px-3 py-2 text-sm font-bold text-[var(--accent)]">
            {msg}
          </p>
        )}
        {error && (
          <p role="alert" className="mt-3 text-sm font-semibold text-[var(--danger)]">
            {error}
          </p>
        )}
      </section>

      <section className="rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)]">
        <h3 className="font-display text-lg font-bold text-[var(--text)]">
          Importar contatos
        </h3>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Cole a lista, um contato por linha: nome e WhatsApp com DDD.
          Exemplo: Maria Silva, (88) 99999-9999
        </p>
        <textarea
          className="mt-3 w-full rounded-2xl bg-[var(--surface-2)] px-4 py-3 text-[var(--text)] ring-1 ring-[var(--border)]"
          rows={5}
          value={listText}
          onChange={(e) => setListText(e.target.value)}
          placeholder={"Maria Silva, (88) 99999-9999\nJoão Santos, (85) 98888-8888"}
          aria-label="Lista de contatos para importar"
        />
        <button
          type="button"
          className={`${btnPrimary} mt-3`}
          disabled={importList.isPending || !listText.trim()}
          onClick={() => importList.mutate()}
        >
          {importList.isPending ? "Importando…" : "Importar lista"}
        </button>
        <div className="mt-5 grid gap-3 sm:grid-cols-[1fr_1fr_auto]">
          <input
            className="rounded-2xl bg-[var(--surface-2)] px-4 py-3 text-[var(--text)] ring-1 ring-[var(--border)]"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Nome do contato"
            aria-label="Nome do contato"
          />
          <input
            className="rounded-2xl bg-[var(--surface-2)] px-4 py-3 text-[var(--text)] ring-1 ring-[var(--border)]"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="WhatsApp com DDD"
            aria-label="WhatsApp do contato"
          />
          <button
            type="button"
            className={btnGhost}
            disabled={addOne.isPending || !name.trim() || !phone.trim()}
            onClick={() => addOne.mutate()}
          >
            Adicionar
          </button>
        </div>
      </section>

      <section className="rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)]">
        <h3 className="font-display text-lg font-bold text-[var(--text)]">
          Contatos da captação
        </h3>
        <p className="mt-1 text-sm text-[var(--dim)]">
          {Object.entries(CAPTACAO_LABELS)
            .map(([k, label]) => `${label}: ${counts[k] ?? 0}`)
            .join(" · ")}
        </p>
        <div className="mt-4 space-y-2">
          {panel.captacao.map((x) => (
            <div
              key={x.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-[var(--surface-2)] px-4 py-3"
            >
              <div>
                <p className="font-bold text-[var(--text)]">{x.name}</p>
                <p className="text-sm text-[var(--dim)]">
                  {x.phone} · {CAPTACAO_LABELS[x.status] ?? x.status}
                  {x.lastContactAt ? ` · chamado em ${fmtDateBR(x.lastContactAt)}` : ""}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {x.status !== "agendou" && x.status !== "nao_quer" && (
                  <button
                    type="button"
                    className={btnGhost}
                    onClick={() => setStatus.mutate({ id: x.id, status: "agendou" })}
                  >
                    Marcou agendou
                  </button>
                )}
                <button
                  type="button"
                  className="inline-flex items-center rounded-xl px-2 py-2 font-semibold text-[var(--danger)]"
                  onClick={() => remove.mutate(x.id)}
                  aria-label={`Excluir ${x.name}`}
                >
                  Excluir
                </button>
              </div>
            </div>
          ))}
          {panel.captacao.length === 0 && (
            <EmptyNote>
              Nenhum contato de captação ainda. Importe a lista de quem já foi
              paciente para a agente chamar de volta.
            </EmptyNote>
          )}
        </div>
      </section>
    </div>
  );
}

function RemindersTab({ panel, clinicId }: { panel: Panel; clinicId: number }) {
  const invalidate = usePanelInvalidate(clinicId);
  const mark = useMutation({
    mutationFn: (id: number) => api.markReminderSent({ clinicId, id }),
    onSuccess: invalidate,
  });
  const pending = panel.reminders.filter((r) => r.status === "pendente");
  const sent = panel.reminders.filter((r) => r.status === "enviado");
  return (
    <div className="space-y-6">
      <p className="text-sm text-[var(--dim)]">
        O sistema cria sozinho o lembrete de <strong>1 dia antes</strong> e o de{" "}
        <strong>1 hora antes</strong> de cada consulta. Com o WhatsApp conectado, o agente
        envia automaticamente; por aqui você acompanha e marca o que já foi.
      </p>
      <section>
        <h3 className="font-display text-lg font-bold text-[var(--text)]">Pendentes ({pending.length})</h3>
        <div className="mt-3 space-y-2">
          {pending.map((r) => (
            <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-[var(--surface)] px-4 py-3 ring-1 ring-[var(--border)]">
              <div>
                <p className="font-bold text-[var(--text)]">
                  {r.patientName}
                  <span className="ml-2 rounded-full bg-[var(--surface-2)] px-2.5 py-0.5 text-xs font-bold text-[var(--accent)]">
                    {r.kind === "24h" ? "Falta 1 dia" : "Falta 1 hora"}
                  </span>
                </p>
                <p className="text-sm text-[var(--dim)]">
                  Consulta {fmtDateTime(r.startsAt)}{r.serviceName ? ` · ${r.serviceName}` : ""}
                </p>
              </div>
              <button type="button" className={btnPrimary} disabled={mark.isPending} onClick={() => mark.mutate(r.id)}>
                <Check size={16} aria-hidden /> Marcar enviado
              </button>
            </div>
          ))}
          {pending.length === 0 && <EmptyNote>Nenhum lembrete pendente. Eles aparecem aqui quando faltar 1 dia — e de novo quando faltar 1 hora — para uma consulta.</EmptyNote>}
        </div>
      </section>
      {sent.length > 0 && (
        <section>
          <h3 className="font-display text-lg font-bold text-[var(--text)]">Já enviados ({sent.length})</h3>
          <div className="mt-3 space-y-2">
            {sent.slice(0, 10).map((r) => (
              <div key={r.id} className="flex items-center justify-between gap-2 rounded-2xl bg-[var(--surface)] px-4 py-3 opacity-70 ring-1 ring-[var(--border)]">
                <p className="font-semibold text-[var(--text)]">
                  {r.patientName} · {r.kind === "24h" ? "1 dia antes" : "1 hora antes"} · {fmtDateTime(r.startsAt)}
                </p>
                <StatusBadge status="enviado" />
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

/* --------------------------------------------------------- testar agente */

type ChatMsg = { role: "patient" | "agent"; text: string };

function AgentTab({ panel, clinicId }: { panel: Panel; clinicId: number }) {
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [input, setInput] = useState("");
  const [error, setError] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const send = useMutation({
    mutationFn: (args: { message: string; history: ChatMsg[] }) =>
      api.testAgent({ clinicId, message: args.message, history: args.history }),
    onSuccess: (res, args) => {
      setMessages((m) => [
        ...m,
        { role: "patient", text: args.message },
        { role: "agent", text: res.reply },
      ]);
      setInput("");
      setError("");
    },
    onError: (e) => setError(e instanceof Error ? e.message : "O agente não respondeu agora. Tente de novo."),
  });
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, send.isPending]);
  const ask = (text: string) => {
    const t = text.trim();
    if (!t || send.isPending) return;
    send.mutate({ message: t, history: messages });
  };
  const firstService = panel.services.find((s) => s.active);
  const suggestions = [
    firstService ? `Quanto custa ${firstService.name.toLowerCase()}?` : null,
    "Qual o horário de funcionamento?",
    panel.plans.some((p) => p.active) ? "Quais planos vocês têm?" : null,
    "Quero marcar uma consulta",
  ].filter((s): s is string => Boolean(s));
  return (
    <div className="mx-auto max-w-xl">
      <p className="text-sm text-[var(--dim)]">
        Converse como se você fosse um paciente. A {panel.clinic.attendantName} responde{" "}
        <strong>somente</strong> com os serviços, preços, horários, planos e regras
        cadastrados neste painel — se algo não estiver cadastrado, ela diz que vai
        confirmar com a equipe, em vez de inventar.
      </p>
      <div className="mt-4 overflow-hidden rounded-3xl bg-[var(--surface)] ring-1 ring-[var(--border)]">
        <div className="flex items-center gap-3 border-b border-[var(--border)] px-4 py-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-full ms-purple-gradient text-white">
            <Bot size={20} aria-hidden />
          </span>
          <div>
            <p className="font-display text-sm font-bold text-[var(--text)]">
              {panel.clinic.attendantName} · {panel.clinic.name}
            </p>
            <p className="text-xs font-semibold text-[var(--accent)]">teste do agente</p>
          </div>
          {messages.length > 0 && (
            <button
              type="button"
              className="ml-auto inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-sm font-semibold text-[var(--dim)]"
              onClick={() => setMessages([])}
            >
              <X size={15} aria-hidden /> Limpar
            </button>
          )}
        </div>
        <div ref={scrollRef} className="h-80 space-y-2 overflow-y-auto px-4 py-4">
          {messages.length === 0 && (
            <p className="py-10 text-center text-sm text-[var(--dim)]">
              Nenhuma mensagem ainda. Toque numa pergunta de exemplo ou escreva a sua.
            </p>
          )}
          {messages.map((m, i) => (
            <div
              key={i}
              className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-3 py-2 text-sm leading-snug ${
                m.role === "patient"
                  ? "ml-auto bg-[#3b1470] text-[#f3eaff] ring-1 ring-[#7c3aed]/50"
                  : "bg-[var(--surface-2)] text-[var(--text)]"
              }`}
            >
              {m.text}
            </div>
          ))}
          {send.isPending && (
            <div className="max-w-[60%] rounded-2xl bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--dim)]">
              {panel.clinic.attendantName} está digitando…
            </div>
          )}
        </div>
        <div className="border-t border-[var(--border)] px-4 py-3">
          <div className="mb-3 flex flex-wrap gap-2">
            {suggestions.map((s) => (
              <button
                key={s}
                type="button"
                className="rounded-full border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--text)]"
                onClick={() => ask(s)}
                disabled={send.isPending}
              >
                {s}
              </button>
            ))}
          </div>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              ask(input);
            }}
          >
            <label className="sr-only" htmlFor="msg-agente">Mensagem para o agente</label>
            <input
              {...FIELDS.testAgent.message}
              id="msg-agente"
              className={inputCls}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Escreva como um paciente…"
            />
            <button type="submit" className={btnPrimary} disabled={send.isPending || !input.trim()} aria-label="Enviar mensagem ao agente">
              <Send size={17} aria-hidden />
            </button>
          </form>
          {error && <p role="alert" className="mt-2 text-sm font-semibold text-[var(--danger)]">{error}</p>}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------ WhatsApp */

// Aba somente leitura para a clínica: quem conecta e vincula o número é
// a equipe da MS, pela conta Kapso da MS. A clínica não cria conta, não
// cola chave e não vê nenhum dado técnico da conexão.
function WhatsAppTab({ panel }: { panel: Panel; clinicId: number }) {
  const clinic = panel.clinic;
  const connected = clinic.whatsappConnected;
  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <section className="rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)]">
        <div className="flex flex-wrap items-start gap-4">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl ms-purple-gradient text-white">
            <MessageCircle size={24} aria-hidden />
          </span>
          <div className="min-w-56 flex-1">
            <h3 className="font-display text-xl font-bold text-[var(--text)]">
              {connected ? "WhatsApp conectado" : "WhatsApp ainda não conectado"}
            </h3>
            <p className="mt-1 leading-relaxed text-[var(--dim)]">
              O número de WhatsApp desta clínica é conectado pela equipe da
              MS. Você não precisa criar conta nem colar chave nenhuma.
            </p>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-bold ${
              connected
                ? "bg-[#2a1656] text-[#e9ddff] ring-1 ring-[#7c3aed]/60"
                : "bg-[#211a33] text-[#d8cdef] ring-1 ring-[#45356e]"
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${connected ? "bg-[#a678f5] shadow-[0_0_10px_rgba(167,120,245,0.9)]" : "bg-[#6b5b8f]"}`}
              aria-hidden
            />
            {connected ? "Conectado" : "Não conectado"}
          </span>
        </div>

        {connected ? (
          <>
            <dl className="mt-5 grid gap-3 sm:grid-cols-2">
              <div className="rounded-2xl bg-[var(--surface-2)] px-4 py-3">
                <dt className="flex items-center gap-1.5 text-xs font-bold text-[var(--dim)]">
                  <Phone size={13} aria-hidden /> Número conectado
                </dt>
                <dd className="mt-1 font-bold text-[var(--text)]">
                  {clinic.whatsappNumber || "Número conectado pela MS"}
                  {clinic.kapsoNumberType === "sandbox"
                    ? " · número de teste"
                    : ""}
                </dd>
              </div>
              <div className="rounded-2xl bg-[var(--surface-2)] px-4 py-3">
                <dt className="text-xs font-bold text-[var(--dim)]">
                  Conectado em
                </dt>
                <dd className="mt-1 font-bold text-[var(--text)]">
                  {clinic.whatsappConnectedAt
                    ? fmtDateTime(clinic.whatsappConnectedAt)
                    : "—"}
                </dd>
              </div>
            </dl>
            <div className="mt-5 rounded-2xl bg-[var(--surface-2)] p-4">
              <p className="flex items-start gap-2 font-semibold text-[var(--text)]">
                <ShieldCheck
                  size={18}
                  className="mt-0.5 shrink-0 text-[var(--accent)]"
                  aria-hidden
                />
                A MS gerencia o atendimento desta clínica neste número
              </p>
              <ul className="mt-2 list-disc space-y-1 pl-9 text-[var(--dim)]">
                <li>
                  Atendimento automático com os serviços, preços, horários,
                  planos e regras cadastrados neste painel.
                </li>
                <li>
                  Agenda, lembretes de 1 dia e de 1 hora antes, e retorno aos
                  clientes inativos — somente dos pacientes desta clínica.
                </li>
                <li>
                  Para trocar ou desconectar o número, fale com a equipe da
                  MS.
                </li>
              </ul>
            </div>
          </>
        ) : (
          <div className="mt-5 rounded-2xl bg-[var(--surface-2)] p-4">
            <p className="font-semibold text-[var(--text)]">
              A equipe da MS conecta o número para você
            </p>
            <p className="mt-1 leading-relaxed text-[var(--dim)]">
              Assim que o número desta clínica estiver conectado, ele aparece
              aqui e o atendimento automático começa a funcionar. Enquanto
              isso, deixe serviços, preços, horários e regras prontos neste
              painel.
            </p>
          </div>
        )}
      </section>
    </div>
  );
}

/* ---------------------------------------------------------- configurações */

type HourRow = { day: string; open: string; close: string; closed: boolean };

const WEEK_DAYS = [
  "Segunda-feira",
  "Terça-feira",
  "Quarta-feira",
  "Quinta-feira",
  "Sexta-feira",
  "Sábado",
  "Domingo",
];

function defaultHours(): HourRow[] {
  return WEEK_DAYS.map((day, i) => ({
    day,
    open: "08:00",
    close: i === 5 ? "12:00" : "18:00",
    closed: i === 6,
  }));
}

function parseHours(hoursJson: string): HourRow[] {
  try {
    const parsed = JSON.parse(hoursJson) as HourRow[];
    if (Array.isArray(parsed) && parsed.length === 7) {
      return WEEK_DAYS.map((day, i) => ({
        day,
        open: parsed[i]?.open ?? "08:00",
        close: parsed[i]?.close ?? "18:00",
        closed: parsed[i]?.closed ?? false,
      }));
    }
  } catch {
    /* cai para o padrão */
  }
  return defaultHours();
}

function SettingsTab({ panel, clinicId }: { panel: Panel; clinicId: number }) {
  const invalidate = usePanelInvalidate(clinicId);
  const c = panel.clinic;
  const [name, setName] = useState(c.name);
  const [ownerName, setOwnerName] = useState(c.ownerName);
  const [email, setEmail] = useState(c.email);
  const [phone, setPhone] = useState(c.phone);
  const [specialty, setSpecialty] = useState(c.specialty);
  const [city, setCity] = useState(c.city);
  const [websiteUrl, setWebsiteUrl] = useState(c.websiteUrl);
  const [attendantName, setAttendantName] = useState(c.attendantName);
  const [knowledge, setKnowledge] = useState(c.knowledge);
  const [rules, setRules] = useState(c.rules);
  const [hours, setHours] = useState<HourRow[]>(() => parseHours(c.hoursJson));
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const [importMsg, setImportMsg] = useState("");
  const save = useMutation({
    mutationFn: () =>
      api.updateClinic({
        clinicId,
        name,
        ownerName,
        email,
        phone,
        specialty,
        city,
        websiteUrl,
        attendantName: attendantName.trim() || "Maria",
        knowledge,
        rules,
        hoursJson: JSON.stringify(hours),
      }),
    onSuccess: () => {
      setSaved(true);
      setError("");
      invalidate();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Não foi possível salvar."),
  });
  const importSite = useMutation({
    mutationFn: () => api.importFromWebsite({ clinicId }),
    onSuccess: (res) => setImportMsg(res.detail),
    onError: (e) => setImportMsg(e instanceof Error ? e.message : "Não foi possível iniciar a leitura do site."),
  });
  const setHour = (i: number, patch: Partial<HourRow>) =>
    setHours((hs) => hs.map((h, j) => (j === i ? { ...h, ...patch } : h)));
  return (
    <form
      className="space-y-6"
      onSubmit={(e) => {
        e.preventDefault();
        if (!name.trim()) {
          setError("Informe o nome da clínica.");
          return;
        }
        setSaved(false);
        save.mutate();
      }}
    >
      <section className="rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)]">
        <h3 className="font-display flex items-center gap-2 text-lg font-bold text-[var(--text)]">
          <Building2 size={20} className="text-[var(--accent)]" aria-hidden /> Dados da clínica
        </h3>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <Field label="Nome da clínica *">
            <input {...FIELDS.updateClinic.name} className={inputCls} value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Dono / responsável">
            <input {...FIELDS.updateClinic.ownerName} className={inputCls} value={ownerName} onChange={(e) => setOwnerName(e.target.value)} />
          </Field>
          <Field label="E-mail">
            <input {...FIELDS.updateClinic.email} className={inputCls} value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Field label="Telefone / WhatsApp">
            <input {...FIELDS.updateClinic.phone} className={inputCls} value={phone} onChange={(e) => setPhone(e.target.value)} />
          </Field>
          <Field label="Especialidade">
            <input {...FIELDS.updateClinic.specialty} className={inputCls} value={specialty} onChange={(e) => setSpecialty(e.target.value)} />
          </Field>
          <Field label="Cidade">
            <input {...FIELDS.updateClinic.city} className={inputCls} value={city} onChange={(e) => setCity(e.target.value)} />
          </Field>
          <Field label="Nome da atendente (o agente se apresenta assim)">
            <input {...FIELDS.updateClinic.attendantName} className={inputCls} value={attendantName} onChange={(e) => setAttendantName(e.target.value)} />
          </Field>
        </div>
      </section>

      <section className="rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)]">
        <h3 className="font-display flex items-center gap-2 text-lg font-bold text-[var(--text)]">
          <Globe size={20} className="text-[var(--accent)]" aria-hidden /> Site oficial da clínica
        </h3>
        <p className="mt-1 text-sm text-[var(--dim)]">
          O agente aprende a clínica por duas fontes: o site oficial e este painel.
          Importe o site e as informações extraídas entram no conhecimento do agente.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <div className="min-w-56 flex-1">
            <label className="sr-only" htmlFor="site-clinica">Endereço do site oficial</label>
            <input
              {...FIELDS.updateClinic.websiteUrl}
              id="site-clinica"
              className={inputCls}
              value={websiteUrl}
              onChange={(e) => setWebsiteUrl(e.target.value)}
              placeholder="https://www.suaclinica.com.br"
            />
          </div>
          <button
            type="button"
            className={btnPrimary}
            disabled={importSite.isPending || !websiteUrl.trim()}
            onClick={() => {
              setImportMsg("");
              importSite.mutate();
            }}
          >
            <Sparkles size={16} aria-hidden />
            {importSite.isPending ? "Iniciando…" : "Ler o site agora"}
          </button>
        </div>
        {importMsg && (
          <p className="mt-3 rounded-xl bg-[var(--surface-2)] px-3 py-2 text-sm font-semibold text-[var(--text)]">
            {importMsg} Salve as configurações para guardar o endereço do site.
          </p>
        )}
        <div className="mt-4">
          <Field label="Conhecimento da clínica (do site e do painel — o agente usa isto)">
            <textarea
              {...FIELDS.updateClinic.knowledge}
              className={`${inputCls} min-h-32`}
              value={knowledge}
              onChange={(e) => setKnowledge(e.target.value)}
              placeholder="Ex.: Endereço, convênios aceitos, formas de pagamento, orientações pré-consulta…"
            />
          </Field>
        </div>
      </section>

      <section className="rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)]">
        <h3 className="font-display flex items-center gap-2 text-lg font-bold text-[var(--text)]">
          <Clock3 size={20} className="text-[var(--accent)]" aria-hidden /> Horário de funcionamento
        </h3>
        <div className="mt-4 space-y-2">
          {hours.map((h, i) => (
            <div key={h.day} className="flex flex-wrap items-center gap-2 rounded-2xl bg-[var(--surface-2)] px-3 py-2">
              <span className="w-32 font-bold text-[var(--text)]">{h.day}</span>
              <label className="flex min-h-9 cursor-pointer items-center gap-2 font-semibold text-[var(--text)]">
                <input
                  type="checkbox"
                  className="h-5 w-5 accent-[#7c3aed]"
                  checked={h.closed}
                  onChange={(e) => setHour(i, { closed: e.target.checked })}
                />
                Fechado
              </label>
              {!h.closed && (
                <>
                  <label className="sr-only" htmlFor={`abre-${i}`}>Abre {h.day}</label>
                  <input
                    id={`abre-${i}`}
                    type="time"
                    className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-[var(--text)]"
                    value={h.open}
                    onChange={(e) => setHour(i, { open: e.target.value })}
                  />
                  <span className="text-[var(--dim)]">às</span>
                  <label className="sr-only" htmlFor={`fecha-${i}`}>Fecha {h.day}</label>
                  <input
                    id={`fecha-${i}`}
                    type="time"
                    className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-[var(--text)]"
                    value={h.close}
                    onChange={(e) => setHour(i, { close: e.target.value })}
                  />
                </>
              )}
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)]">
        <h3 className="font-display flex items-center gap-2 text-lg font-bold text-[var(--text)]">
          <Bot size={20} className="text-[var(--accent)]" aria-hidden /> Regras do agente
        </h3>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Tudo que você escrever aqui, o agente é obrigado a cumprir — sempre.
        </p>
        <div className="mt-3">
          <Field label="Regras e orientações para o agente">
            <textarea
              {...FIELDS.updateClinic.rules}
              className={`${inputCls} min-h-32`}
              value={rules}
              onChange={(e) => setRules(e.target.value)}
              placeholder={"Ex.:\n- Nunca ofereça desconto sem autorização.\n- Emergência: orientar a procurar o pronto-socorro e avisar a equipe.\n- Pagamento pode ser parcelado em até 3x no cartão."}
            />
          </Field>
        </div>
      </section>

      {error && <p role="alert" className="text-sm font-semibold text-[var(--danger)]">{error}</p>}
      {saved && (
        <p className="rounded-xl bg-[var(--surface-2)] px-3 py-2 text-sm font-bold text-[var(--accent)]">
          Configurações salvas. O agente já passa a atender com essas informações.
        </p>
      )}
      <button type="submit" className={`${btnPrimary} w-full py-3 text-base`} disabled={save.isPending}>
        {save.isPending ? "Salvando…" : "Salvar configurações da clínica"}
      </button>
    </form>
  );
}

/* ------------------------------------------------------ perfil e suporte */

function ProfileTab({
  panel,
  go,
}: {
  panel: Panel;
  go: (tab: PanelTab) => void;
}) {
  const c = panel.clinic;
  const currentMonthlyPriceCents = useMonthlyPriceCents();
  const plans = usePlans();
  const [selectedPlanMonths, setSelectedPlanMonths] = useState(1);
  const [checkoutError, setCheckoutError] = useState("");
  const [checkoutReturn] = useState(() => {
    if (typeof window === "undefined") return "";
    const value = new URLSearchParams(window.location.search).get(
      "assinatura",
    );
    if (value) {
      window.history.replaceState(null, "", window.location.pathname);
    }
    return value ?? "";
  });
  const subscribe = useMutation({
    mutationFn: () =>
      api.createCheckoutSession({ clinicId: c.id, planMonths: selectedPlanMonths }),
    onSuccess: (res) => {
      window.location.href = res.url;
    },
    onError: (e) =>
      setCheckoutError(
        e instanceof Error
          ? e.message
          : "Não foi possível abrir o pagamento agora.",
      ),
  });
  const rows: Array<{ label: string; value: string }> = [
    { label: "Nome da clínica", value: c.name || "—" },
    { label: "Dono / responsável", value: c.ownerName || "—" },
    { label: "E-mail de acesso", value: c.email || "—" },
    { label: "Telefone", value: c.phone || "—" },
    { label: "Especialidade", value: c.specialty || "—" },
    { label: "Cidade", value: c.city || "—" },
    { label: "Site oficial", value: c.websiteUrl || "—" },
    { label: "Nome da atendente do agente", value: c.attendantName || "—" },
    {
      label: "WhatsApp do atendimento",
      value: c.whatsappConnected
        ? `Conectado${c.whatsappNumber ? ` · ${c.whatsappNumber}` : ""}`
        : "Não conectado",
    },
    {
      label: "Cliente desde",
      value: c.createdAt ? new Date(c.createdAt).toLocaleDateString("pt-BR") : "—",
    },
  ];
  return (
    <div className="space-y-6">
      <section className="rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)]">
        <div className="flex flex-wrap items-center gap-3">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--surface-2)] text-[var(--accent)]">
            <CircleUserRound size={26} aria-hidden />
          </span>
          <div className="min-w-0">
            <h2 className="font-display text-xl font-bold text-[var(--text)]">Perfil da clínica</h2>
            <p className="text-sm text-[var(--dim)]">
              Os dados da sua conta na MS. Para corrigir qualquer informação, use o botão de editar.
            </p>
          </div>
          <span className="ml-auto">
            <StatusBadge status={c.status} />
          </span>
        </div>
        <dl className="mt-5 grid gap-3 sm:grid-cols-2">
          {rows.map((r) => (
            <div key={r.label} className="rounded-2xl bg-[var(--surface-2)] px-4 py-3">
              <dt className="text-xs font-extrabold uppercase tracking-wider text-[var(--dim)]">
                {r.label}
              </dt>
              <dd className="mt-0.5 break-words font-bold text-[var(--text)]">{r.value}</dd>
            </div>
          ))}
        </dl>
        <button
          type="button"
          onClick={() => go("config")}
          className={`${btnPrimary} mt-5`}
        >
          <Pencil size={16} aria-hidden /> Editar dados em Configurações
        </button>
      </section>

      <section className="rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)]">
        <h3 className="font-display flex items-center gap-2 text-lg font-bold text-[var(--text)]">
          <Wallet size={20} className="text-[var(--accent)]" aria-hidden /> Assinatura
        </h3>
        <div className="mt-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="font-display text-2xl font-extrabold text-[var(--text)]">
            {c.lifetime ? "Conta vitalícia" : `${brl(c.monthlyPriceCents)}/mês`}
          </span>
          <span className="font-semibold text-[var(--dim)]">{c.planName}</span>
        </div>
        <p className="mt-2 text-sm text-[var(--dim)]">
          {c.lifetime
            ? "Sua conta tem acesso para sempre, sem mensalidade."
            : "Plano mensal da sua clínica na MS. Mudanças de plano são feitas pela equipe da MS."}
        </p>
        {!c.lifetime && (
          <>
            <p className="mt-2 text-sm text-[var(--dim)]">
              Situação:{" "}
              <strong className="text-[var(--text)]">
                {stripeStatusLabel(c)}
              </strong>
              {c.trialExpired
                ? " · seu teste grátis terminou e o atendimento automático está pausado. Assine abaixo para continuar."
                : c.status === "trial" && c.trialDaysLeft !== null && c.stripeStatus !== "active"
                  ? ` · teste grátis: ${c.trialDaysLeft === 1 ? "falta 1 dia" : `faltam ${c.trialDaysLeft} dias`}`
                  : c.status === "trial" && c.stripeStatus !== "active"
                    ? " · você está no período de teste"
                    : ""}
            </p>
            {checkoutReturn === "sucesso" && (
              <p role="status" className="mt-3 font-semibold text-[var(--accent)]">
                Pagamento recebido! Sua assinatura é ativada automaticamente
                em instantes — atualize a página para conferir.
              </p>
            )}
            {checkoutReturn === "cancelada" && (
              <p role="status" className="mt-3 font-semibold text-[var(--dim)]">
                Assinatura não concluída. Nada foi cobrado; você pode assinar
                quando quiser pelo botão abaixo.
              </p>
            )}
            {c.stripeStatus === "active" || c.stripeStatus === "trialing" ? (
              <p className="mt-3 text-sm font-semibold text-[var(--accent)]">
                Assinatura em dia. Obrigado por fazer parte da MS!
              </p>
            ) : c.stripeStatus === "past_due" || c.stripeStatus === "unpaid" ? (
              <p className="mt-3 rounded-xl bg-[var(--surface-2)] px-3 py-2 text-sm font-semibold text-[var(--danger)]">
                O último pagamento não foi confirmado. Confira o cartão ou
                fale com a equipe MS para regularizar — seu painel continua
                funcionando.
              </p>
            ) : c.stripeConfigured ? (
              <>
                <p className="mt-4 text-sm font-semibold text-[var(--text)]">
                  Escolha o plano — 7 dias grátis em qualquer plano:
                </p>
                <div className="mt-2 grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Escolha o plano">
                  {plans.map((p) => (
                    <button
                      key={p.months}
                      type="button"
                      role="radio"
                      aria-checked={selectedPlanMonths === p.months}
                      onClick={() => setSelectedPlanMonths(p.months)}
                      className={`rounded-2xl px-4 py-3 text-left ring-1 transition ${selectedPlanMonths === p.months ? "bg-[var(--surface-2)] ring-2 ring-[var(--accent)]" : "bg-[var(--surface-2)] ring-[var(--border)]"}`}
                    >
                      <span className="font-display block font-bold text-[var(--text)]">
                        {planLabel(p.months)} · {brl(p.monthlyPriceCents)}/mês
                      </span>
                      <span className="text-sm text-[var(--dim)]">
                        {p.commitment
                          ? `No cartão, compromisso de ${planLabel(p.months)}`
                          : "Sem compromisso"}
                      </span>
                    </button>
                  ))}
                </div>
                {c.planMonths ? (
                  <p className="mt-3 text-sm text-[var(--dim)]">
                    Plano assinado:{" "}
                    <strong className="text-[var(--text)]">
                      {planLabel(c.planMonths)}
                      {c.planMonthlyPriceCents ? ` · ${brl(c.planMonthlyPriceCents)}/mês` : ""}
                    </strong>
                    {c.commitmentEndsAt
                      ? ` · compromisso até ${fmtDateBR(c.commitmentEndsAt)}`
                      : ""}
                  </p>
                ) : null}
                <button
                  type="button"
                  className={`${btnPrimary} mt-4`}
                  disabled={subscribe.isPending}
                  onClick={() => {
                    setCheckoutError("");
                    subscribe.mutate();
                  }}
                >
                  <Wallet size={17} aria-hidden />
                  {subscribe.isPending
                    ? "Abrindo pagamento seguro…"
                    : `Assinar plano ${planLabel(selectedPlanMonths)} por ${brl(plans.find((p) => p.months === selectedPlanMonths)?.monthlyPriceCents ?? currentMonthlyPriceCents)}/mês`}
                </button>
              </>
            ) : (
              <p className="mt-3 rounded-xl bg-[var(--surface-2)] px-3 py-2 text-sm font-semibold text-[var(--dim)]">
                A cobrança ainda não foi ativada. Fale com a equipe MS.
              </p>
            )}
            {checkoutError && (
              <p role="alert" className="mt-3 font-semibold text-[var(--danger)]">
                {checkoutError}
              </p>
            )}
          </>
        )}
      </section>
    </div>
  );
}

function SupportTab({
  panel,
  go,
}: {
  panel: Panel;
  go: (tab: PanelTab) => void;
}) {
  const c = panel.clinic;
  const topics: Array<{
    icon: typeof MessageCircle;
    title: string;
    text: string;
    actionLabel: string;
    tab: PanelTab;
  }> = [
    {
      icon: MessageCircle,
      title: "WhatsApp não está atendendo",
      text: c.whatsappConnected
        ? "Seu WhatsApp está conectado. Se o agente parou de responder, confira a conexão e teste o agente."
        : "Seu WhatsApp ainda não está conectado. Conecte o número da clínica para o agente começar a atender.",
      actionLabel: c.whatsappConnected ? "Ver a conexão do WhatsApp" : "Conectar o WhatsApp",
      tab: "whatsapp",
    },
    {
      icon: Bot,
      title: "O agente respondeu algo errado",
      text: "O agente só responde com o que está no seu painel: serviços, preços, horários, planos e regras. Corrija a informação em Configurações e teste de novo.",
      actionLabel: "Abrir Configurações",
      tab: "config",
    },
    {
      icon: BellRing,
      title: "Lembretes dos pacientes",
      text: "Os lembretes de 1 dia e de 1 hora antes das consultas ficam na lista de Lembretes, prontos para você acompanhar.",
      actionLabel: "Ver Lembretes",
      tab: "lembretes",
    },
    {
      icon: CalendarClock,
      title: "Dúvida na agenda",
      text: "Consultas agendadas, confirmadas, concluídas e canceladas ficam organizadas na Agenda da clínica.",
      actionLabel: "Abrir a Agenda",
      tab: "agenda",
    },
  ];
  return (
    <div className="space-y-6">
      <section className="rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)]">
        <div className="flex items-center gap-3">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--surface-2)] text-[var(--accent)]">
            <LifeBuoy size={26} aria-hidden />
          </span>
          <div>
            <h2 className="font-display text-xl font-bold text-[var(--text)]">Suporte</h2>
            <p className="text-sm text-[var(--dim)]">
              Os problemas mais comuns se resolvem aqui mesmo, em poucos toques:
            </p>
          </div>
        </div>
        <div className="mt-5 grid gap-3 md:grid-cols-2">
          {topics.map((t) => (
            <article
              key={t.title}
              className="flex flex-col rounded-2xl bg-[var(--surface-2)] p-4"
            >
              <h3 className="flex items-center gap-2 font-bold text-[var(--text)]">
                <t.icon size={18} aria-hidden className="shrink-0 text-[var(--accent)]" />
                {t.title}
              </h3>
              <p className="mt-1.5 flex-1 text-sm text-[var(--dim)]">{t.text}</p>
              <button
                type="button"
                onClick={() => go(t.tab)}
                className="mt-3 inline-flex items-center gap-1 self-start font-bold text-[var(--accent)]"
              >
                {t.actionLabel} <ArrowRight size={15} aria-hidden />
              </button>
            </article>
          ))}
        </div>
      </section>

      <section className="rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)]">
        <h3 className="font-display text-lg font-bold text-[var(--text)]">
          Não resolveu? Fale com a equipe da MS
        </h3>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Para plano, cobrança ou qualquer problema que continue, fale com a equipe da MS
          pelo canal onde você contratou o serviço. Tenha em mãos o nome da clínica
          {" "}(<strong className="text-[var(--text)]">{c.name}</strong>) e o e-mail da conta
          {c.email ? (
            <>
              {" "}(<strong className="text-[var(--text)]">{c.email}</strong>)
            </>
          ) : null}
          {" "}— assim seu atendimento é localizado na hora.
        </p>
      </section>
    </div>
  );
}

/* ------------------------------------------------------------- o painel */

function ClinicPanel({
  clinicId,
  onExit,
  exitLabel = "Voltar ao painel dos donos",
}: {
  clinicId: number;
  onExit: () => void;
  exitLabel?: string;
}) {
  const panel = useQuery({
    queryKey: ["clinic-panel", clinicId],
    queryFn: () => api.getClinicPanel({ clinicId }),
  });
  // Aba ativa do menu lateral persistida por clínica: atualizar a
  // página (F5) volta para a MESMA aba, não para a Dashboard.
  const [tab, setTab] = useState<PanelTab>(() => loadClinicTab(clinicId));
  useEffect(() => {
    saveClinicTab(clinicId, tab);
  }, [clinicId, tab]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [focusPatient, setFocusPatient] = useState<number | null>(null);
  const data = panel.data;
  const pendingReminders = data?.reminders.filter((r) => r.status === "pendente").length ?? 0;
  const go = (t: PanelTab) => {
    setTab(t);
    setMenuOpen(false);
  };
  // Menu lateral: TODAS as funções do painel, organizadas em grupos.
  type NavItem = {
    key: PanelTab;
    label: string;
    icon: typeof LayoutDashboard;
    badge?: number;
    alert?: boolean;
  };
  const navGroups: Array<{ title: string; items: NavItem[] }> = [
    {
      title: "Visão geral",
      items: [{ key: "visao", label: "Dashboard", icon: LayoutDashboard }],
    },
    {
      title: "Atendimento",
      items: [
        {
          key: "whatsapp",
          label: "WhatsApp",
          icon: MessageCircle,
          alert: data ? !data.clinic.whatsappConnected : false,
        },
        { key: "agenda", label: "Agenda", icon: CalendarClock },
        { key: "lembretes", label: "Lembretes", icon: BellRing, badge: pendingReminders },
      ],
    },
    {
      title: "Clientes",
      items: [
        { key: "pacientes", label: "Pacientes", icon: Users },
        { key: "reativacao", label: "Reativação", icon: UserRoundPlus },
        { key: "captacao", label: "Captação", icon: UserRoundPlus },
      ],
    },
    {
      title: "Gestão",
      items: [
        { key: "catalogo", label: "Serviços e planos", icon: Sparkles },
        { key: "faturamento", label: "Faturamento", icon: PiggyBank },
      ],
    },
    {
      title: "Agente e ajustes",
      items: [
        { key: "agente", label: "Testar agente", icon: Bot },
        { key: "config", label: "Configurações", icon: Settings2 },
      ],
    },
    {
      title: "Conta",
      items: [
        { key: "perfil", label: "Perfil", icon: CircleUserRound },
        { key: "suporte", label: "Suporte", icon: LifeBuoy },
      ],
    },
  ];
  const activeLabel =
    navGroups.flatMap((g) => g.items).find((i) => i.key === tab)?.label ?? "Dashboard";
  const renderNav = () => (
    <nav aria-label="Menu do painel da clínica" className="space-y-5">
      {navGroups.map((g) => (
        <div key={g.title}>
          <p className="px-3 text-xs font-extrabold uppercase tracking-wider text-[var(--dim)]">
            {g.title}
          </p>
          <ul className="mt-1.5 space-y-1">
            {g.items.map((item) => {
              const active = tab === item.key;
              return (
                <li key={item.key}>
                  <button
                    type="button"
                    aria-current={active ? "page" : undefined}
                    onClick={() => go(item.key)}
                    className={`flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left font-bold transition ${
                      active
                        ? "ms-purple-gradient text-[var(--accent-ink)] shadow-[0_10px_24px_-12px_rgba(124,58,237,0.85)]"
                        : "text-[var(--text)] hover:bg-[var(--surface-2)]"
                    }`}
                  >
                    <item.icon size={19} aria-hidden className="shrink-0" />
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    {item.alert && !active && (
                      <span
                        className="h-2 w-2 shrink-0 rounded-full bg-[var(--warn)]"
                        role="img"
                        aria-label="WhatsApp ainda não conectado"
                      />
                    )}
                    {item.badge ? (
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-bold ${
                          active ? "bg-black/25 text-white" : "bg-[#b91c1c] text-white"
                        }`}
                      >
                        {item.badge}
                      </span>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
  // Rodapé do menu: Sair fica sempre visível, no fim da lista de funções.
  const renderExit = () => (
    <div className="mt-6 border-t border-[var(--border)] pt-4">
      <button
        type="button"
        onClick={onExit}
        aria-label={`Sair — ${exitLabel}`}
        className="flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left font-bold text-[var(--danger)] transition hover:bg-[var(--surface-2)]"
      >
        <LogOut size={19} aria-hidden className="shrink-0" />
        <span className="min-w-0 flex-1 truncate">Sair</span>
      </button>
    </div>
  );
  return (
    <main className="mx-auto max-w-7xl px-4 py-6">
      {panel.isPending && <p className="text-[var(--dim)]">Carregando o painel da clínica…</p>}
      {panel.error && (
        <p role="alert" className="font-semibold text-[var(--danger)]">
          Não foi possível carregar esta clínica. Ela pode ter sido excluída no painel dos donos.
        </p>
      )}
      {data && (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="font-display text-2xl font-bold text-[var(--text)] md:text-3xl">
              {data.clinic.name}
            </h1>
            <StatusBadge status={data.clinic.status} />
            <button
              type="button"
              onClick={() => setTab("whatsapp")}
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-bold ${
                data.clinic.whatsappConnected
                  ? "bg-[#2a1656] text-[#e9ddff] ring-1 ring-[#7c3aed]/60"
                  : "bg-amber-950/70 text-amber-200 ring-1 ring-amber-500/40"
              }`}
              aria-label={
                data.clinic.whatsappConnected
                  ? "WhatsApp conectado — ver a conexão"
                  : "WhatsApp não conectado — conectar agora"
              }
            >
              <MessageCircle size={14} aria-hidden />
              {data.clinic.whatsappConnected
                ? `WhatsApp conectado${data.clinic.whatsappNumber ? ` · ${data.clinic.whatsappNumber}` : ""}`
                : "WhatsApp não conectado — conectar"}
            </button>
            {data.clinic.status === "bloqueada" && (
              <p className="w-full text-sm font-semibold text-[var(--danger)]">
                Clínica bloqueada no painel dos donos: o agente não atende enquanto estiver bloqueada.
              </p>
            )}
          </div>
          <div className="mt-6 lg:flex lg:items-start lg:gap-6">
            {/* Menu lateral fixo (telas grandes) */}
            <aside className="sticky top-24 hidden w-64 shrink-0 rounded-3xl bg-[var(--surface)] p-4 shadow-sm ring-1 ring-[var(--border)] lg:block">
              {renderNav()}
              {renderExit()}
            </aside>

            {/* Menu no celular: botão que abre a lista de funções */}
            <div className="mb-4 lg:hidden">
              <button
                type="button"
                onClick={() => setMenuOpen((v) => !v)}
                aria-expanded={menuOpen}
                aria-controls="menu-painel-clinica"
                className="flex w-full items-center gap-3 rounded-2xl bg-[var(--surface)] px-4 py-3 font-bold text-[var(--text)] shadow-sm ring-1 ring-[var(--border)]"
              >
                <Menu size={20} aria-hidden className="shrink-0 text-[var(--accent)]" />
                <span className="min-w-0 flex-1 truncate text-left">Menu · {activeLabel}</span>
                <ChevronRight
                  size={18}
                  aria-hidden
                  className={`shrink-0 text-[var(--dim)] transition ${menuOpen ? "rotate-90" : ""}`}
                />
              </button>
              {menuOpen && (
                <div
                  id="menu-painel-clinica"
                  className="mt-2 rounded-3xl bg-[var(--surface)] p-4 shadow-sm ring-1 ring-[var(--border)]"
                >
                  {renderNav()}
                  {renderExit()}
                </div>
              )}
            </div>

            <div className="min-w-0 flex-1">
              {tab === "visao" && <Overview panel={data} go={go} />}
              {tab === "whatsapp" && <WhatsAppTab panel={data} clinicId={clinicId} />}
              {tab === "agenda" && <AgendaTab panel={data} clinicId={clinicId} />}
              {tab === "pacientes" && (
                <PatientsTab
                  panel={data}
                  clinicId={clinicId}
                  onReactivate={(pid) => {
                    setFocusPatient(pid);
                    go("reativacao");
                  }}
                />
              )}
              {tab === "catalogo" && <CatalogTab panel={data} clinicId={clinicId} />}
              {tab === "faturamento" && <RevenueTab panel={data} clinicId={clinicId} />}
              {tab === "reativacao" && (
                <OutreachTab panel={data} clinicId={clinicId} focusPatientId={focusPatient} />
              )}
              {tab === "captacao" && <CaptacaoTab panel={data} clinicId={clinicId} />}
              {tab === "lembretes" && <RemindersTab panel={data} clinicId={clinicId} />}
              {tab === "agente" && <AgentTab panel={data} clinicId={clinicId} />}
              {tab === "config" && <SettingsTab panel={data} clinicId={clinicId} />}
              {tab === "perfil" && <ProfileTab panel={data} go={go} />}
              {tab === "suporte" && <SupportTab panel={data} go={go} />}
            </div>
          </div>
        </>
      )}
    </main>
  );
}

/* ------------------------------------------------------------------ app */

type View =
  | { kind: "vendas" }
  | { kind: "auth"; tab: "entrar" | "cadastro" }
  | { kind: "admin" }
  | { kind: "clinica"; clinicId: number; from: "auth" | "admin" | "vendas" };

/* ---------------------------------------------------- sessão persistida */

// A sessão (quem entrou) e a tela atual ficam gravadas no aparelho, para
// atualizar a página (F5) NÃO voltar para o login nem para a página de
// vendas: a pessoa reabre exatamente onde estava — painel da clínica,
// painel dos donos e a aba ativa do menu lateral. NENHUMA senha é
// gravada: só o tipo de tela, o id da clínica, o nome do dono e a sessão
// assinada curta das donas (12h), usada nas configurações da plataforma. Só o
// botão Sair encerra a sessão; atualizar a página, nunca.
const SESSION_KEY = "ms-session-v1";

const PANEL_TABS: readonly PanelTab[] = [
  "visao",
  "whatsapp",
  "agenda",
  "pacientes",
  "catalogo",
  "faturamento",
  "reativacao",
  "captacao",
  "lembretes",
  "agente",
  "config",
  "perfil",
  "suporte",
];

function clinicTabStorageKey(clinicId: number): string {
  return `ms-clinic-tab-${clinicId}`;
}

function loadClinicTab(clinicId: number): PanelTab {
  try {
    const raw = window.localStorage.getItem(clinicTabStorageKey(clinicId));
    if (raw && (PANEL_TABS as readonly string[]).includes(raw)) {
      return raw as PanelTab;
    }
  } catch {
    /* sem persistência disponível — começa na Dashboard */
  }
  return "visao";
}

function saveClinicTab(clinicId: number, tab: PanelTab): void {
  try {
    window.localStorage.setItem(clinicTabStorageKey(clinicId), tab);
  } catch {
    /* sem persistência disponível — a aba fica só nesta sessão */
  }
}

function clearClinicTab(clinicId: number): void {
  try {
    window.localStorage.removeItem(clinicTabStorageKey(clinicId));
  } catch {
    /* nada a limpar */
  }
}

function isValidView(v: unknown): v is View {
  if (typeof v !== "object" || v === null) return false;
  const kind = (v as { kind?: unknown }).kind;
  if (kind === "vendas" || kind === "admin") return true;
  if (kind === "auth") {
    const tab = (v as { tab?: unknown }).tab;
    return tab === "entrar" || tab === "cadastro";
  }
  if (kind === "clinica") {
    const clinicId = (v as { clinicId?: unknown }).clinicId;
    const from = (v as { from?: unknown }).from;
    return (
      typeof clinicId === "number" &&
      Number.isFinite(clinicId) &&
      clinicId > 0 &&
      (from === "auth" || from === "admin" || from === "vendas")
    );
  }
  return false;
}

type StoredSession = { view: View; adminName: string; adminToken: string };

function loadStoredSession(): StoredSession | null {
  try {
    const raw = window.localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null) return null;
    const view = (parsed as { view?: unknown }).view;
    const adminName = (parsed as { adminName?: unknown }).adminName;
    const adminToken = (parsed as { adminToken?: unknown }).adminToken;
    if (!isValidView(view)) return null;
    return {
      view,
      adminName: typeof adminName === "string" ? adminName : "",
      adminToken: typeof adminToken === "string" ? adminToken : "",
    };
  } catch {
    return null;
  }
}

function saveStoredSession(session: StoredSession): void {
  try {
    window.localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    /* sem persistência disponível — a sessão fica só na memória */
  }
}

function clearStoredSession(): void {
  try {
    window.localStorage.removeItem(SESSION_KEY);
  } catch {
    /* nada a limpar */
  }
}

// Links diretos: só a ABERTURA inicial lê o caminho da URL.
// /cadastro abre a tela de criar conta, /entrar abre o login e /admin
// abre o painel das donas (se a dona já estiver logada neste aparelho)
// ou o login — depois de entrar como dona, cai no painel das donas.
// A raiz e qualquer outro caminho mantêm o comportamento de sempre:
// sessão salva restaurada ou página de vendas. Navegar dentro do app
// continua por estado, sem trocar a URL.
function viewFromPath(session: StoredSession | null): View | null {
  try {
    const path = window.location.pathname.replace(/\/+$/, "") || "/";
    if (path === "/cadastro") return { kind: "auth", tab: "cadastro" };
    if (path === "/entrar") return { kind: "auth", tab: "entrar" };
    if (path === "/admin") {
      return session?.adminToken
        ? { kind: "admin" }
        : { kind: "auth", tab: "entrar" };
    }
    return null;
  } catch {
    return null;
  }
}

export function App() {
  // Restaura a sessão salva ANTES da primeira pintura: quem já entrou
  // reabre direto no painel onde estava, sem passar pelo login.
  const [initialSession] = useState<StoredSession | null>(() =>
    loadStoredSession(),
  );
  const [view, setView] = useState<View>(
    () =>
      viewFromPath(initialSession) ??
      initialSession?.view ?? { kind: "vendas" },
  );
  const [adminName, setAdminName] = useState<string>(
    () => initialSession?.adminName ?? "",
  );
  const [adminToken, setAdminToken] = useState<string>(
    () => initialSession?.adminToken ?? "",
  );
  const monthlyPriceCents = useMonthlyPriceCents();

  // Toda mudança de tela/nome é gravada na hora: F5 restaura igual.
  useEffect(() => {
    saveStoredSession({ view, adminName, adminToken });
  }, [view, adminName, adminToken]);

  // Sair de verdade: apaga a sessão gravada e volta para o login.
  const endSessionToLogin = () => {
    clearStoredSession();
    setAdminName("");
    setAdminToken("");
    setView({ kind: "auth", tab: "entrar" });
  };
  return (
    <div className="ms-app-bg min-h-screen font-[family-name:var(--font-body)] text-[var(--text)]">
      <header className="sticky top-0 z-20 border-b border-[var(--border)] bg-[var(--surface)]/90 pt-safe backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-nowrap items-center gap-1.5 px-3 py-3 sm:gap-2 sm:px-4">
          <button
            type="button"
            onClick={() => setView({ kind: "vendas" })}
            className="font-display flex shrink-0 items-center gap-2 text-xl font-extrabold text-[var(--text)]"
            aria-label="MS — ir para a página de vendas"
          >
            <span className="flex h-8 w-8 items-center justify-center rounded-xl ms-purple-gradient font-display text-sm font-extrabold text-white shadow-[0_8px_20px_-8px_rgba(124,58,237,0.85)] sm:h-9 sm:w-9 sm:text-base">
              MS
            </span>
            <span className="hidden sm:inline">Atendimento p/ clínicas</span>
          </button>
          {/* Entrar / Criar conta só fazem sentido antes do login: depois de
              entrar (painel dos donos ou painel da clínica) eles somem. */}
          {(view.kind === "vendas" || view.kind === "auth") && (
            <nav className="ml-auto flex min-w-0 flex-nowrap items-center gap-1.5 sm:gap-2" aria-label="Navegação principal">
              <button
                type="button"
                onClick={() => setView({ kind: "auth", tab: "entrar" })}
                aria-pressed={view.kind === "auth"}
                className={`ms-float-btn ms-float-btn-2 inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1.5 text-xs font-bold ring-1 transition hover:-translate-y-0.5 min-[420px]:px-3 min-[420px]:text-[13px] sm:gap-2 sm:px-4 sm:py-2 sm:text-base ${
                  view.kind === "auth"
                    ? "ms-purple-gradient text-white ring-[#a678f5]/50"
                    : "bg-[var(--surface)]/70 text-[var(--text)] ring-[var(--border)] backdrop-blur"
                }`}
              >
                <Lock size={13} aria-hidden className="shrink-0 sm:size-[15px]" /> Entrar
              </button>
              <button
                type="button"
                onClick={() => setView({ kind: "auth", tab: "cadastro" })}
                className="ms-float-btn ms-float-btn-3 whitespace-nowrap rounded-full ms-purple-gradient px-2.5 py-1.5 text-xs font-bold text-white ring-1 ring-[#a678f5]/50 transition hover:-translate-y-0.5 min-[420px]:px-3 min-[420px]:text-[13px] sm:px-4 sm:py-2 sm:text-base"
              >
                Criar conta
              </button>
            </nav>
          )}
        </div>
      </header>

      {view.kind === "vendas" && (
        <SalesPage
          onLogin={() => setView({ kind: "auth", tab: "entrar" })}
          onSignup={() => setView({ kind: "auth", tab: "cadastro" })}
        />
      )}
      {view.kind === "auth" && (
        <AuthPage
          initialTab={view.tab}
          onClinicLogin={(id) => setView({ kind: "clinica", clinicId: id, from: "auth" })}
          onAdminLogin={(name, token) => {
            setAdminName(name);
            setAdminToken(token);
            setView({ kind: "admin" });
          }}
        />
      )}
      {view.kind === "admin" && (
        <SuperAdmin
          adminName={adminName}
          adminToken={adminToken}
          onLogout={endSessionToLogin}
          onOpenClinic={(id) => setView({ kind: "clinica", clinicId: id, from: "admin" })}
        />
      )}
      {view.kind === "clinica" && (
        <ClinicPanel
          key={view.clinicId}
          clinicId={view.clinicId}
          exitLabel={
            view.from === "admin"
              ? "Voltar ao painel dos donos"
              : view.from === "auth"
                ? "Voltar ao login"
                : "Voltar à página de vendas"
          }
          onExit={() => {
            if (view.from === "admin") {
              // Veio do painel dos donos: Sair da clínica volta para lá,
              // sem encerrar a sessão do dono.
              setView({ kind: "admin" });
            } else {
              // Sair da clínica encerra a sessão gravada: a próxima
              // abertura cai no login, não neste painel.
              clearClinicTab(view.clinicId);
              endSessionToLogin();
            }
          }}
        />
      )}

      <footer className="border-t border-[var(--border)] py-6 text-center text-sm text-[var(--dim)]">
        MS — atendimento automático para clínicas · {brl(monthlyPriceCents)}/mês por clínica
      </footer>
    </div>
  );
}
