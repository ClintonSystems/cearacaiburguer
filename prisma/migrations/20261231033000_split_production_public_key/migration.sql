-- Campo separado: nenhum valor ou conexao de TEST e migrado para producao.
ALTER TABLE "MercadoPagoConnection" ADD COLUMN "productionPublicKey" TEXT;
