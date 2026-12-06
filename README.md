# MS — Atendimento automático para clínicas

Repositório **exclusivo da MS** (SaaS de atendimento automático no WhatsApp para clínicas odontológicas e outras clínicas). Não contém nenhum código do sistema MW — são produtos separados, com repositórios e projetos separados.

## Produção na Vercel

- **Projeto Vercel:** `ms-maria-wislandia` (mesma conta/time Vercel da Maria)
- **Endereço:** https://ms-maria-wislandia.vercel.app
- **Publicação automática:** este repositório está ligado ao projeto na Vercel. Cada push na branch `main` publica uma nova versão em produção automaticamente — não é preciso fazer deploy manual.
- **Branch de produção:** `main`

## O que tem neste repositório

| Caminho | O que é |
| --- | --- |
| `index.html` + `assets/` | A interface da MS pronta para o navegador (página de vendas, painel da clínica e super admin), servida pela Vercel |
| `vercel.json` | Configuração de publicação da Vercel (site estático, sem etapa de build) |
| `source/` | O código-fonte completo da MS para controle de versão: `source/client` (interface React), `source/server` (ações e regras do backend) e `source/drizzle` (estrutura do banco de dados) |

## Variáveis de ambiente

- `AI_GATEWAY_API_KEY` — chave do agente de IA (Vercel AI Gateway, modelo padrão `openai/gpt-4o-mini`). A chave fica **somente** nas variáveis de ambiente do projeto na Vercel. Nunca coloque a chave neste repositório.

## Como atualizar

1. Atualize os arquivos (interface em `index.html`/`assets/` e/ou o código-fonte em `source/`).
2. Faça push para a branch `main`.
3. A Vercel publica a nova versão em produção sozinha, em instantes.

## Observação sobre o backend

A interface publicada na Vercel é a vitrine e os painéis da MS. O backend com o banco de dados das clínicas (cadastros, agenda, faturamento, conexão WhatsApp via Kapso) roda no ambiente do sistema MS; cada clínica só acessa os próprios dados — o agente de cada clínica responde somente com os dados do painel e do site daquela clínica.
