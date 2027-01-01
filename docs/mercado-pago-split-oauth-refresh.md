# Renovacao programada do OAuth Split (producao)

A rotina nao cria pagamentos, estornos ou cancelamentos. Reutiliza o modelo
MercadoPagoConnection, sem migracao. O cadastro OAuth e o ambiente TEST
continuam inalterados.

## Ativacao controlada

Inicialmente, configure **somente**:
- MP_SPLIT_PRODUCTION_REFRESH_ENABLED=false (Production, Config)
- CRON_SECRET: segredo exclusivo de 32 bytes aleatorios em base64url
  (Production, Secret). Nunca utilize o segredo do webhook, a chave
  criptografica ou qualquer outra credencial existente.

O schedule em vercel.json verifica diariamente as 05:00 UTC (02:00 BRT).
A rota GET /api/cron/mercado-pago-split-refresh requer o Bearer CRON_SECRET.
Enquanto a flag estiver false, nao consulta ou altera o banco nem chama o MP.
O agendamento nao habilita nenhuma cobranca.

Somente depois de confirmar a autorizacao do vendedor, o banco produtivo,
a configuracao de processamento e o procedimento de reautorizacao em caso
de falha, habilite a flag. A rotina usa a configuracao de processamento
produtivo, nao a de cadastro, e rejeita Preview e TEST. Nenhuma credencial
real e usada nos testes unitarios.

A renovacao ocorre quando faltam ate 14 dias, mas antes do vencimento.
A rotina exige identidade, ambiente, escopos e credenciais anteriores validos.
Reserva a tentativa por updateMany atomico antes do POST /oauth/token.
Os dois tokens novos sao cifrados e gravados juntos, liberando a reserva.
Nao ha repeticao automatica do POST. Se o MP omitir a public_key na resposta
de renovacao, conserva a chave OAuth do vendedor anteriormente validada.
A Public Key do integrador usada no checkout nao e alterada.

## Observacao operacional

Confira a execucao e o codigo resultante nos logs do agendador. A rotina
retorna NOT_DUE, REFRESHED, IN_PROGRESS, DISABLED, NOT_CONNECTED,
REVIEW_REQUIRED ou UNAVAILABLE, sem retornar dados de credenciais.
Durante uma renovacao, a reserva pode tornar a conexao temporariamente
indisponivel para novos acessos; operacoes que ja estavam em andamento
devem seguir as regras existentes de idempotencia e conciliacao.

O refresh_token e de uso unico: se houver timeout, resposta invalida,
erro remoto ou falha de persistencia depois de reservar, nao se sabe
com seguranca se a credencial anterior continua valida. A rotina preserva
a reserva e tenta marcar REAUTHORIZATION_REQUIRED. Se uma interrupcao
impedir a marcacao, uma reserva antiga retorna REVIEW_REQUIRED. Nao limpe
a reserva, apague a conexao nem repita cegamente o refresh; pagamentos
historicos dependem da identidade original. A reautorizacao controlada
da conexao existente precisa ser implementada/homologada antes de habilitar
o job real. Atualmente o fluxo de convite inicial bloqueia conexao existente.

Referencias:
https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/additional-content/security/oauth/renewal
https://www.mercadopago.com.br/developers/pt/reference/authentication/oauth/_oauth_token/post
https://vercel.com/docs/schedules/cron-jobs/manage-cron-jobs
