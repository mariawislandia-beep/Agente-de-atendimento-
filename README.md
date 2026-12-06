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
| `api/actions.js` | O backend de produção na Vercel (função serverless, Node sem dependências): recebe `POST /actions` e executa as mesmas ações do backend original — login da clínica, acesso dos donos, painel, agenda, faturamento, reativação e agente |
| `vercel.json` | Configuração de publicação da Vercel: `/actions` vai para a função `api/actions.js`; o resto cai na interface |
| `source/` | O código-fonte completo da MS para controle de versão: `source/client` (interface React), `source/server` (ações e regras do backend) e `source/drizzle` (estrutura do banco de dados) |

## Variáveis de ambiente

- `AI_GATEWAY_API_KEY` — chave do agente de IA (Vercel AI Gateway, modelo padrão `openai/gpt-4o-mini`). A chave fica **somente** nas variáveis de ambiente do projeto na Vercel. Nunca coloque a chave neste repositório. Sem ela, o agente de atendimento responde com as regras do painel (sem inventar nada).
- `BLOB_READ_WRITE_TOKEN` — token do Blob privado da Vercel (store `ms-maria-wislandia-db`), criado automaticamente quando o store foi ligado ao projeto. É ele que guarda o banco de dados da MS em produção. Nunca coloque o token neste repositório.

## Como atualizar

1. Atualize os arquivos (interface em `index.html`/`assets/` e/ou o código-fonte em `source/`).
2. Faça push para a branch `main`.
3. A Vercel publica a nova versão em produção sozinha, em instantes.

## Como funciona o backend em produção

- A função `api/actions.js` atende `POST /actions` com `{ action, args }` e devolve `{ data }` (ou `{ error }` com mensagem em português quando a ação falha, ex.: senha incorreta).
- O banco de dados é um documento JSON guardado no Blob **privado** da Vercel (store `ms-maria-wislandia-db`, região `iad1`). Só a função serverless lê e grava esse documento, usando o `BLOB_READ_WRITE_TOKEN` — o navegador nunca vê o token nem o documento.
- Senhas (clínicas e donos): só o hash PBKDF2 fica gravado; a senha em texto nunca é gravada em lugar nenhum.
- Acesso dos donos: o banco já nasce com os dois donos (Maria e Samuel, 50% cada) sem e-mail e sem senha. O acesso é definido pela ação `setOwnerAccess` (só o hash é gravado) — a dona define o e-mail e a senha de cada dono depois da publicação, sem que a senha apareça em código, commit ou log.
- Login com e-mail de dono no formulário da clínica: o servidor recusa com a orientação de usar o acesso dos donos na mesma página de login, em vez de um erro genérico.
