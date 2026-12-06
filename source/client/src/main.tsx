import { setFailureNoticeText, spaceQueryClient } from "@hatch/space-sdk/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./theme.css";

// Aviso de falha das ações em português: sem isto, quando o servidor não
// responde (ex.: a cópia estática da Vercel, sem servidor de ações), o SDK
// mostraria o texto genérico em inglês "Something went wrong…".
setFailureNoticeText((_error, message) => {
  switch (message) {
    case "Something went wrong. Please try again.":
      return "Algo deu errado ao falar com o servidor. Tente de novo.";
    case "The app is busy right now. Please try again in a moment.":
      return "O sistema está ocupado agora. Tente de novo em instantes.";
    case "The app could not confirm the result. Reload to check your changes before trying again.":
      return "Não foi possível confirmar o resultado. Recarregue a página para conferir antes de tentar de novo.";
    case "This isn't available while the app is shared.":
      return "Isto não está disponível nesta visualização.";
    default:
      return undefined;
  }
});

const rootEl = document.querySelector<HTMLElement>("[data-generated-space-root]");
if (!rootEl) {
  throw new Error("missing generated space root element");
}

// If you edit this file: keep `<QueryClientProvider client={spaceQueryClient}>`
// wrapping the app (every space shares the SDK's QueryClient), and keep
// BOTH the `hatch-space-root` class AND the `data-hatch-space-root`
// attribute on the outer div. The SDK styles select on
// `.hatch-space-root[data-hatch-space-root]` to apply mobile safe-area
// insets (notches, gesture bars, etc.), correct viewport sizing, and the
// hosting header/chrome offsets — dropping either breaks layout silently.
createRoot(rootEl).render(
  <StrictMode>
    <QueryClientProvider client={spaceQueryClient}>
      <div className="hatch-space-root" data-hatch-space-root>
        <App />
      </div>
    </QueryClientProvider>
  </StrictMode>,
);
