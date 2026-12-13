# Open Finance pessoal

A integração lê exclusivamente os itens proxy do MeuPluggy vinculados à aplicação e a um usuário autenticado do Finanças do Max. O backend guarda somente os campos financeiros usados na interface. Identificadores de itens devem ser cadastrados pelo operador. Cadastre novos bancos no MeuPluggy e adicione o ID proxy autorizado quando ele aparecer na aplicação.

## Configuração

1. Faça uma cópia no Neon antes da ativação. Use a branch de testes para aplicar e verificar `prisma/open-finance-additive.sql`. A migration cria tabelas de trava e eventos; a estrutura atual dos documentos financeiros permanece compatível.
2. No projeto Vercel `app-financas`, use os segredos já cadastrados `PLUGGY_CLIENT_ID` e `PLUGGY_CLIENT_SECRET`. Defina `PLUGGY_ITEM_IDS` com os IDs proxy do Dashboard, separados por vírgulas. Defina `OPEN_FINANCE_OWNER_ID` com o ID do titular autenticado, confirmado em `/api/session` a partir da sessão do próprio titular. Mantenha `OPEN_FINANCE_IMPORT_ENABLED=false` durante a verificação. Cada alteração de ambiente exige um novo deploy.
3. Em Configurações → Open Finance → Verificar conexões, confirme as três conexões sem gravar lançamentos. Após exportar o backup individual, o titular pode usar Configurações → Começar com dados vazios. Confirme explicitamente a limpeza antes de ativar `OPEN_FINANCE_IMPORT_ENABLED=true`. A primeira importação também recusa uma carteira com registros preexistentes.
4. No Dashboard da Pluggy, configure `https://app-financas-kappa-khaki.vercel.app/api/open-finance/webhook` e selecione `item/created`, `item/updated`, `item/error`, `item/deleted`, `transactions/created`, `transactions/updated` e `transactions/deleted`. Grave o segredo de assinatura em `PLUGGY_WEBHOOK_SECRET` no Production da Vercel. Nenhum segredo vai no URL. O endpoint exige a assinatura HMAC oficial e o ID da aplicação e do item autorizados. A rotina diária já agendada na Vercel também reconcilia os itens quando a importação está ativa.
5. Em Configurações → Open Finance, toque em **Sincronizar dados**. Confira as informações importadas e os registros para revisão. Use a edição de um lançamento para guardar uma descrição local ou lembrar sua categoria. As faturas sincronizadas usam o vencimento informado e levam em conta os pagamentos registrados pela instituição.

## Comportamento

- O MeuPluggy atualiza as conexões em seu próprio ciclo diário. A sincronização do app lê a cópia disponível. A listagem global de itens e a atualização manual de um item proxy não estão disponíveis no acesso pessoal.
- Pix interno exige dois lançamentos com a mesma referência, valores opostos e contas diferentes. Pix, TED e outras transferências sem confirmação ficam para revisão. Débitos de fatura não entram como compras, movimentos de investimentos ficam separados do consumo e saldos de investimentos não são acrescentados ao saldo bancário. Créditos de cartão documentados como estorno ou cashback reduzem a despesa da fatura vinculada.
- A importação preserva as versões anteriores até haver confirmação de exclusão na origem. IDs de transações podem mudar após uma reconexão. Confira a identidade do item e possíveis duplicidades antes de substituir IDs. O app conserva registros históricos e sinaliza a troca quando reconhece a instituição.
- Valores em outra moeda, faturas sem vencimento identificável, saldos não fornecidos e operações ambíguas vão para conferência. O saldo de uma conta conectada vem do banco. Quando disponível, o valor que a instituição identifica como aplicado automaticamente é mantido separado e não somado novamente.
- Os dados de investimentos e reservas dependem dos produtos autorizados e retornados em cada conexão. Consulte a situação real em Verificar conexões e nas posições importadas.

## Renovação e retorno à versão anterior

- Para renovar o consentimento, entre no MeuPluggy ou autorize novamente o conector proxy na aplicação do Dashboard conforme o aviso recebido. Confira o novo `itemId` e a correspondência com o histórico antes de atualizar a lista de IDs.
- Para trocar as credenciais da aplicação, gere um segredo no Dashboard e substitua as variáveis de produção na Vercel. Reimplante e rode Verificar conexões. A chave temporária é renovada pelo backend.
- Para interromper a sincronização, desative `OPEN_FINANCE_IMPORT_ENABLED` e reimplante. Desative a entrega do webhook se necessário. Também é possível reverter o deploy pelo histórico da Vercel. As tabelas aditivas podem permanecer.
- A reversão de código não estorna os dados. Para restaurar o documento do titular, use o backup JSON feito no app. Para recuperar a partir da branch Neon, extraia somente o documento do titular a partir da cópia e restaure pelo fluxo do app, preservando dados de outros usuários. A restauração deve ser feita pelo titular após conferir o conteúdo do backup.
