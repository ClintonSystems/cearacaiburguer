# Funcionamento do cardápio

No dashboard de `/admin`, o administrador pode pausar/retomar o recebimento de novos pedidos e selecionar dias inteiros de folga semanal. A pausa manual não expira. Retomar a pausa não ignora uma folga programada. Dias 0–6 correspondem a domingo–sábado e são avaliados em America/Sao_Paulo. Não há configuração de horários parciais nesta etapa.

A instalação atualmente possui um restaurante por banco. A rota de alteração exige sessão administrativa, mesma origem e somente um restaurante cadastrado. A configuração de funcionamento não modifica a comissão, as flags financeiras nem os produtos. A flag global ORDERS_ENABLED continua obrigatória.

O cardápio permanece consultável. As telas de produto e sacola indicam a indisponibilidade. Abas antigas podem mostrar o estado anterior; a criação do pedido consulta o banco novamente e revalida na transação, com bloqueio da linha do restaurante, antes do INSERT. Pedido e comissão continuam sendo criados atomicamente. A pausa não modifica cobranças, cancelamentos, estornos nem pedidos já registrados. Um pedido anterior ainda pode concluir o pagamento, mesmo após a pausa.

## Implantação

A migration 20270101160000_restaurant_availability é aditiva: acrescenta ordersPaused (false) e closedWeekdays (lista vazia). Nenhum dia é fechado sem configuração explícita. Aplicar primeiro no banco de homologação, gerar Prisma Client, executar npm run check e npm run build com o .env correto. Somente após validar a homologação e atualizar o backup de produção, aplicar a migration de produção ANTES de publicar este código. Não usar migrate reset, db push ou migrate dev em produção. Não ativar flags de cobrança para testar esta alteração.

## Teste manual em homologação

- Dashboard desktop: rolar até o final de dashboard, pedidos, produtos e configurações; menu lateral permanece visível e possui rolagem própria se a altura for insuficiente.
- Mobile: menu recolhível abre e fecha normalmente, sem ocupar permanentemente a tela.
- Com a loja pausada: visitar a página do restaurante, menu e URL direta de produto; navegar no catálogo, mas não adicionar/finalizar pedido.
- Manter checkout aberto em outra aba antes da pausa. Depois de a pausa ser confirmada, tentar enviar: não deve criar pedido nem comissão.
- Retomar em um dia não marcado: novo pedido de homologação permitido somente se as flags preexistentes permitirem.
- Marcar o dia atual como folga: retomada manual não permite pedidos nesse dia. Remover a folga e verificar retorno do funcionamento.
- Confirmar que pedidos anteriores permanecem acessíveis, e que o estado de pagamentos/estornos e histórico financeiro não foi alterado pela pausa.
