# Recuperacao controlada da conexao OAuth Split

Nao requer migration. O cadastro inicial CONTINUA usando o modo CONNECT
padrao. Reconectar nao significa cadastrar um segundo vendedor: o mesmo
registro MercadoPagoConnection e seu ID sao preservados, incluindo todos
os vinculos financeiros existentes.

## Estado normal (inclusive antes do primeiro cadastro)

- MP_SPLIT_PRODUCTION_RECONNECT_ENABLED=false
- Nao use RECONNECT no primeiro cadastro de um restaurante.
- Nao altere a chave criptografica, seller ID, aplicacao ou banco para
  tentar recuperar uma conexao.

## Em caso de expiracao, falha ambigua de refresh ou revisao necessaria

Agende manutencao. Suspenda novas vendas e operacoes financeiras; aguarde
requisicoes/execucoes em andamento, inclusive cron de deploy anterior.
Revise pagamentos pendentes antes de iniciar. Uma interrupcao de webhook
pode atrasar conciliacoes, que precisam ser verificadas ao retomar.
Nao modifique ou apague os tokens antigos, as reservas de refresh ou os
registros Payment diretamente no banco.

Use todas as configuracoes e protecoes de cadastro produtivo descritas em
mercado-pago-split-production-oauth.md, e explicitamente:

```dotenv
MP_SPLIT_ENVIRONMENT=PRODUCTION
MP_SPLIT_OAUTH_ENABLED=true
MP_SPLIT_PRODUCTION_OAUTH_ENABLED=true
MP_SPLIT_PRODUCTION_RECONNECT_ENABLED=true
MP_SPLIT_PRODUCTION_REFRESH_ENABLED=false
MP_SPLIT_PRODUCTION_PROCESSING_ENABLED=false
MP_SPLIT_PRODUCTION_CHARGES_ENABLED=false
ORDERS_ENABLED=false
MP_SPLIT_PAYMENTS_ENABLED=false
MP_SPLIT_WEBHOOK_ENABLED=false
MP_SPLIT_REFUNDS_ENABLED=false
MP_SPLIT_PIX_CANCEL_ENABLED=false
MP_SPLIT_PRODUCTION_REFUNDS_ENABLED=false
MP_SPLIT_PRODUCTION_PIX_CANCEL_ENABLED=false
```

As flags legadas de cadastro continuam obrigatoriamente desativadas,
inclusive WhatsApp, e o marcador MP_ACCESS_TOKEN deve ser
disabled-for-oauth-enrollment. Confirme tambem o marcador do token
transparente, se existir. Publique as configuracoes no deployment correto.
Nao habilite processamento enquanto a flag de reconexao estiver ligada.

O operador financeiro autenticado em sessao valida, mesma origem, gera
um convite pelo POST /api/admin/financeiro/mercado-pago/oauth com
confirmed: true, password (a propria senha financeira) e mode: "RECONNECT".
O modo CONNECT continua sendo o padrao quando mode e omitido. O painel
/gestao-financeira permite gerar e copiar o convite RECONNECT quando as
flags de recuperacao estiverem corretas. Nao exponha a senha, o link completo ou o codigo
OAuth em logs, Git ou conversa de suporte.

O cliente abre o convite temporario de uso unico e autoriza a mesma conta
Mercado Pago anteriormente vinculada. O retorno valida ambiente, vendedor,
escopos e credenciais; a tentativa e reservada antes do intercambio externo,
e a finalizacao usa a mesma identidade e o mesmo ID de conexao. Somente os
campos de autorizacao sao atualizados. Nenhuma cobranca ou estorno e enviado.

Conexoes saudaveis, desconectadas, de teste, de outro vendedor ou com
reserva incompleta sao bloqueadas. Uma reserva antiga completa somente e
elegivel apos 30 minutos, com cron/operacao suspensos. Esse intervalo e
uma politica conservadora local, nao uma garantia do Mercado Pago de
cancelamento de requisicoes. Em caso de timeout ou falha ambigua, mantenha
a reserva, investigue e gere novo convite apenas apos o intervalo e
confirmacao de que nenhuma execucao anterior continua ativa. Nao repita
automaticamente o codigo de autorizacao.

## Apos sucesso

Confirme o mesmo ID, seller, aplicacao e ambiente, status CONNECTED,
tokenExpiresAt futuro e ambos os campos de reserva nulos, sem exibir tokens.
Desabilite RECONNECT e OAUTH de cadastro. Somente restaure processamento,
webhook, refresh e operacoes previamente homologadas, usando os marcadores
e protecoes de operacao corretos. Verifique conciliacao dos pagamentos
pendentes. Mantenha novas cobrancas bloqueadas ate aprovar o piloto
produtivo. Nao habilite flags financeiras somente porque a reconexao
retornou sucesso.

Em caso de falha, nao force status CONNECTED e nao substitua a conta
vendedora: mantenha a manutencao e investigue.
