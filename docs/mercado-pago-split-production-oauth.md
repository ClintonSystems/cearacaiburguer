# Etapa 1: cadastro OAuth de producao, sem pagamentos

Este patch nao habilita pagamentos, webhook, conciliacao, cancelamentos ou
estornos de producao. A configuracao a seguir e para uma implantacao privada
de cadastro OAuth do estabelecimento, depois de verificar o banco, aplicar a
migracao e aprovar os testes completos. Nao copie os placeholders como valores.

A origem permitida nesta etapa e https://cearacaiburguer.com.br ou
https://www.cearacaiburguer.com.br. Use a origem canonica de fato instalada,
com o callback exatamente cadastrado no Mercado Pago. Se o dominio for outro,
revise a lista de origens antes de habilitar a etapa.

## Variaveis exclusivas do cadastro produtivo

Configure somente no gerenciador de segredos do servidor de producao. Nao
inclua valores reais no repositorio nem mande credenciais por chat.

```dotenv
MP_SPLIT_ENVIRONMENT=PRODUCTION
MP_SPLIT_OAUTH_ENABLED=true
MP_SPLIT_PRODUCTION_OAUTH_ENABLED=true
MP_SPLIT_PRODUCTION_ORIGIN=https://cearacaiburguer.com.br
MP_SPLIT_PRODUCTION_REDIRECT_URI=https://cearacaiburguer.com.br/api/mercado-pago/oauth/callback
MP_SPLIT_PRODUCTION_CLIENT_ID=<id-app-producao>
MP_SPLIT_PRODUCTION_CLIENT_SECRET=<secret-app-producao>
MP_SPLIT_PRODUCTION_RESTAURANT_SLUG=ceara-acai-burguer
MP_SPLIT_PRODUCTION_SELLER_ID=<id-real-do-vendedor-autorizado>
MP_SPLIT_PRODUCTION_OAUTH_ENCRYPTION_KEY=<chave-base64url-exclusiva-de-32-bytes>
MP_SPLIT_PRODUCTION_DATABASE_HOST=<hostname-pooler-neon-producao>
MP_SPLIT_PRODUCTION_DIRECT_HOST=<hostname-direct-neon-producao>
MP_SPLIT_PRODUCTION_DATABASE_NAME=<nome-real-do-banco>
DATABASE_URL=<conexao-pooler-producao-com-sslmode-require>
DIRECT_URL=<conexao-direta-producao-com-sslmode-require>
MP_ACCESS_TOKEN=disabled-for-oauth-enrollment
MP_TRANSPARENT_ACCESS_TOKEN=disabled-for-oauth-enrollment
ORDERS_ENABLED=false
MP_TRANSPARENT_ENABLED=false
MP_TRANSPARENT_CARD_ENABLED=false
MP_SPLIT_PAYMENTS_ENABLED=false
MP_SPLIT_WEBHOOK_ENABLED=false
MP_SPLIT_REFUNDS_ENABLED=false
MP_SPLIT_PIX_CANCEL_ENABLED=false
MP_PIX_TEST_APPROVAL=false
MP_PIX_CANCEL_ENABLED=false
MP_REFUNDS_ENABLED=false
WHATSAPP_ENABLED=false
```

O runtime precisa de NODE_ENV=production (Next start / deploy de producao).
A chave de criptografia produtiva deve ser gerada e guardada de forma segura
e persistente no gerenciador de segredos; nunca reutilize a de homologacao.
Nao altere nem apague MP_OAUTH_ENCRYPTION_KEY do sandbox.

O banco deve ser uma instancia/endereco Neon de producao separado da
homologacao e dos testes. A configuracao verifica os dois hosts esperados,
o schema publico, a correspondencia pooler/direct, o nome do banco e SSL.
Nao coloque uma URL completa nas variaveis *_HOST; use apenas o hostname.

## Validacao antes de migrar ou habilitar

1. Aplicar o patch e executar npx prisma generate, npm run check e git diff --check.
2. Confirmar os hosts de producao e de homologacao a partir do painel Neon,
   sem expor passwords; realizar backup e revisar migracoes pendentes.
3. Aplicar a migracao aditiva primeiro na homologacao, com o arquivo de
   ambiente isolado confirmado. Retestar os fluxos OAuth de TEST.
4. Somente apos a revisao e autorizacao, migrar a base produtiva e cadastrar
   o restaurante por meio do convite OAuth existente, protegido pela sessao
   financeira e confirmacao de senha.
   No dominio definitivo, abra /gestao-financeira, entre com a sessao
   financeira, confirme a sua senha no painel Autorizacao Mercado Pago e
   copie o convite de uso unico (10 minutos). Nao abra o link no seu
   navegador e nao publique o link. Envie somente ao titular autorizado.
5. Conferir que a conexao registrada e PRODUCTION, que productionPublicKey
   existe e testPublicKey esta nula, sem exibir tokens ou chave privada.
6. Manter as flags de pagamentos desativadas. A etapa seguinte adapta e
   homologa reservacao, pagamentos, concilicao, webhook e estornos de producao.

O deploy de cadastro desabilita novos pedidos: nao use estas flags diretamente
em uma loja aberta ao publico sem coordenar a janela de manutencao.
