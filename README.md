# Ceará Açaí Burguer — Sistema de Delivery

Sistema de gestão de pedidos e delivery desenvolvido
pela **Clinton Systems**, destinado ao atendimento digital
do estabelecimento Ceará Açaí Burguer.

## Funcionalidades

- Cardápio digital responsivo
- Carrinho de compras
- Gestão de produtos e categorias
- Gestão de pedidos em tempo real
- Acompanhamento de pedidos pelo consumidor
- Cálculo de taxas de entrega
- Pagamentos via Pix e cartão de crédito
- Parcelamento no cartão
- Pagamento em dinheiro na entrega
- Integração com Mercado Pago
- Cancelamento de pedidos e estornos
- Gestão de comissões
- Gestão financeira com acesso exclusivo
- Notificações e comunicação via WhatsApp
- Gestão de imagens dos produtos

## Tecnologias

- Next.js
- React
- TypeScript
- Tailwind CSS
- Prisma ORM
- PostgreSQL
- Neon Database
- Mercado Pago
- Cloudinary
- Google Maps API
- Lucide React

## Arquitetura

```text
src/
├── app/          # Páginas e rotas da aplicação
├── components/   # Componentes reutilizáveis
└── lib/          # Serviços e regras de negócio

prisma/
├── schema.prisma
└── migrations/

scripts/          # Ferramentas de desenvolvimento
tests/            # Testes automatizados
public/           # Arquivos estáticos
```

## Instalação

Clone o repositório utilizando uma conta autorizada:

```bash
git clone git@github-clinton-systems:ClintonSystems/cearacaiburguer.git cearacaiburguer.com.br

cd cearacaiburguer.com.br

npm ci

npx prisma generate
```

## Variáveis de ambiente

A aplicação necessita de configurações individuais
para banco de dados, autenticação e serviços externos.

As principais variáveis incluem:

| Variável                              | Finalidade                       |
| ------------------------------------- | -------------------------------- |
| DATABASE_URL                          | Conexão principal com PostgreSQL |
| DIRECT_URL                            | Conexão direta para migrações    |
| ADMIN_PASSWORD                        | Autenticação administrativa      |
| ADMIN_SESSION_SECRET                  | Proteção das sessões             |
| FINANCE_ADMIN_PASSWORD                | Acesso financeiro exclusivo      |
| NEXT_PUBLIC_APP_URL                   | URL da aplicação                 |
| MP_TRANSPARENT_ACCESS_TOKEN           | Mercado Pago                     |
| NEXT_PUBLIC_MP_TRANSPARENT_PUBLIC_KEY | Checkout transparente            |
| MP_TRANSPARENT_WEBHOOK_SECRET         | Validação dos webhooks           |
| CLOUDINARY_CLOUD_NAME                 | Armazenamento de imagens         |
| CLOUDINARY_API_KEY                    | Integração Cloudinary            |
| CLOUDINARY_API_SECRET                 | Autenticação Cloudinary          |
| GOOGLE_MAPS_API_KEY                   | Serviços de localização          |
| WHATSAPP_ACCESS_TOKEN                 | Integração WhatsApp              |

As credenciais devem permanecer exclusivamente
nos ambientes autorizados.

Nunca publique arquivos .env, senhas, tokens
ou backups de bancos de dados.

## Desenvolvimento e homologação

Utilize somente bancos isolados e credenciais
de teste durante o desenvolvimento.

O projeto possui um script específico para o ambiente
de homologação autorizado:

```bash
node scripts/dev-checkout-sandbox.cjs
```

Endereço local:

http://127.0.0.1:3001

Esse script requer configuração prévia das variáveis
e do banco de testes correspondente.

Não utilize credenciais de produção para simulações.

## Validação do código

```bash
npx tsc --noEmit

git diff --check
```

O build deve ser validado com as variáveis apropriadas
e um banco autorizado:

```bash
npm run build
```

## Situação das integrações financeiras

- Checkout transparente: implementado e testado
  em homologação.
- Cancelamentos e estornos: implementados e testados
  em homologação.
- Comissões internas: implementadas.
- Split automático: pendente de liberação e integração
  definitiva com o Mercado Pago.
- Webhooks de produção: pendentes de validação.

## Segurança

- Separação dos ambientes de desenvolvimento e produção.
- Validação de origem das requisições administrativas.
- Autenticação administrativa.
- Controle financeiro com acesso exclusivo.
- Validação de notificações de pagamento.
- Proteção contra duplicidade de transações.
- Backups e controle de migrações.
- Verificação de credenciais expostas com Gitleaks.

## Desenvolvimento e manutenção

**Clinton Systems | Clintin dos Sites**

Soluções digitais, desenvolvimento web
e sistemas personalizados.

## Direitos e utilização

Projeto de código privado destinado à operação
autorizada do estabelecimento contratante.

A utilização, manutenção e distribuição do software
estão sujeitas às condições comerciais e contratuais
acordadas entre as partes.

Copyright © 2026 Clinton Systems.
