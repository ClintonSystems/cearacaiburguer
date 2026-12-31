# Split 1:1 — etapa 3: estorno integral e cancelamento Pix

Base: bfc96c0 (processamento e conciliacao da etapa 2).
Esta etapa nao altera o schema nem cria migration.

## Estado

- Reserva e operacoes verificam ambiente, conexao, aplicacao, vendedor,
  credencial e identificadores financeiros. Respostas remotas exigem
  live_mode booleano equivalente ao ambiente.
- Novos estornos integrais exigem autorizacao explicita antes da reserva e
  novamente antes do POST, com a conexao confirmada. O POST usa apenas a
  chave de idempotencia persistida, sem repeticao automatica em erro.
- A consulta e a conciliacao de estornos ja reservados sao independentes
  da habilitacao de novos POSTs. Nao dependem de novas vendas ativas.
- Estorno confirmado exige principal exato, status remoto e historico
  autenticado consistente; valor parcial ou divergente fica em revisao.
  O ajuste contabil da comissao nao representa um repasse independente.
- O fallback de listagem HTTP 405 continua exclusivo de TEST.
  Producao exige a consulta dedicada; divergencias entre o historico e
  o resumo do pagamento nao finalizam o estorno.
- Cancelamento Pix preserva comprovacao de nao recebimento antes de PUT.
  Apos a mutacao, somente um novo GET autenticado confirma cancelamento.
  Uma tentativa incerta nao gera nova cobranca nem estorno.
- Rotas administrativas nao recorrem ao fluxo legado em PRODUCTION Split.
- As integracoes legadas, WhatsApp automatico e simulacao Pix continuam
  desativadas no modo de processamento produtivo.
- **A trava de criacao de cobrancas reais permanece no codigo.**
  Nenhuma variavel deve ser ligada agora.

## Novas variaveis dedicadas (manter false ou ausentes)

| Variavel | Finalidade |
| --- | --- |
| MP_SPLIT_PRODUCTION_REFUNDS_ENABLED | Opt-in separado para novos estornos reais |
| MP_SPLIT_PRODUCTION_PIX_CANCEL_ENABLED | Opt-in separado para cancelamentos Pix reais |

Em producao, cada operacao exige tambem a flag Split correspondente
(MP_SPLIT_REFUNDS_ENABLED ou MP_SPLIT_PIX_CANCEL_ENABLED) e o webhook
habilitado. Nao usar MP_REFUNDS_ENABLED ou MP_PIX_CANCEL_ENABLED para
habilitar Split. O cadastro OAuth nao pode executar essas operacoes.
Manter as variaveis existentes de TEST inalteradas.

Um desligamento de novas vendas nao deve impedir o estorno de um pagamento
real ja recebido. Para interromper novos estornos, desligar
MP_SPLIT_REFUNDS_ENABLED; manter o processamento e o webhook validos
permite a conciliacao de reservas ja efetuadas.

## Homologacao pendente, antes da entrega

1. Executar npm run check e regressao integrada TEST: cartao aprovado,
   webhook, estorno integral de pedido novo e cancelamento de Pix nao pago.
2. Confirmar banco produtivo isolado, migrations, OAuth e identidade correta
   do vendedor; nao copiar dados de homologacao. Verificar qual Public Key
   da aplicacao integradora deve ser usada com o token OAuth do vendedor
   conforme a documentacao do Split e a conta conectada.
3. Verificar o ciclo de renovacao das credenciais e o webhook real.
4. Preparar um piloto restrito antes de remover a trava de cobrancas
   reais, com acesso controlado, teto individual e acompanhamento manual.
5. Validar carteira do vendedor e do marketplace, valores do pedido,
   taxa da plataforma, estorno integral e cancelamento Pix no ambiente
   real. O Mercado Pago informa que saldo insuficiente pode impedir
   devolucao integral; nao tentar devolucoes paralelas automaticamente.
6. Somente liberar checkout publico apos verificacao dos casos acima.

Referencias oficiais:
- https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/integration-configuration/integrate-marketplace
- https://www.mercadopago.com.br/developers/pt/reference/online-payments/checkout-api-payments/create-refund/post
- https://www.mercadopago.com.br/developers/en/reference/online-payments/checkout-api-payments/get-refunds/get
- https://www.mercadopago.com.br/developers/pt/reference/online-payments/checkout-api-payments/create-cancellation/put
