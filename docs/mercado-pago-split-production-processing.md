# Split 1:1 — etapa 2: isolamento do processamento

Base: commit 3bb0ae5 e migration de public key produtiva (etapa 1).
Nao ha nova migration nesta etapa.

Registro historico da etapa 2. A etapa 3 esta em
[operacoes produtivas](mercado-pago-split-production-operations.md).

## Estado seguro

- O cadastro OAuth de producao continua separado do processamento.
- A reserva, a criacao e a conciliacao usam a identidade e o ambiente da conexao.
- A Public Key e o Access Token de TEST nunca fazem fallback para PRODUCTION.
- A resposta autenticada do provedor deve declarar `live_mode` coerente.
- O webhook usa o segredo do ambiente selecionado, separado de TEST.
- As rotas antigas nao sao fallback quando o ambiente Split e PRODUCTION.
- **Cobrancas reais seguem bloqueadas pelo codigo, mesmo se todas as flags
  estiverem ligadas.** A etapa seguinte deve concluir cancelamentos, estornos
  e homologacao real antes de remover essa barreira.
- O teto piloto planejado e 10000 centavos por pagamento (R$ 100,00), em
  centavos inteiros. Nao configura este valor no Mercado Pago.

## Configuracao e homologacao

Nao alterar as variaveis de TEST atuais. Manter o ambiente de producao sem
cobrancas e sem processamento enquanto o cadastro OAuth da etapa 1 estiver
em andamento.

O modo de processamento produtivo usa as configuracoes de identidade, banco,
criptografia e callback definidas na etapa 1, em conjunto com estas variaveis
(documentacao da configuracao futura, nao instrucoes de ativacao):

| Variavel | Finalidade |
| --- | --- |
| MP_SPLIT_PRODUCTION_PROCESSING_ENABLED | Separa processamento de cadastro OAuth |
| MP_SPLIT_PRODUCTION_OAUTH_ENABLED | Deve ficar false durante processamento |
| MP_SPLIT_PRODUCTION_CHARGES_ENABLED | Manter false nesta etapa |
| MP_SPLIT_PRODUCTION_WEBHOOK_SECRET | Assinatura exclusiva da aplicacao produtiva |
| MP_SPLIT_PRODUCTION_MAX_PAYMENT_IN_CENTS | Teto futuro do piloto, maximo 10000 |
| MP_ACCESS_TOKEN | Sentinela disabled-for-split-production durante processamento |
| MP_TRANSPARENT_ACCESS_TOKEN | Ausente ou mesma sentinela durante processamento |

Os estornos e cancelamentos produtivos, as integracoes legadas, a simulacao
Pix e WhatsApp ficam desativados durante o processamento desta etapa.
A conciliacao de estorno integral solicitado localmente continua exclusiva
de TEST. Estorno externo em pagamento aprovado requer revisao financeira.

Nao copiar pagamentos de TEST para o banco produtivo, nao reutilizar segredos
e nao publicar o checkout real antes dos testes integrados.

## Testes

```bash
npm run check
git diff --check
```

Revalidar cartao, webhook e cancelamento Pix no ambiente TEST ja existente.
Aprovacao Pix em sandbox e estornos/cancelamentos de producao permanecem
pendentes de homologacao; nenhum teste unitario realiza cobranca.
