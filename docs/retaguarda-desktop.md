# API da Retaguarda Desktop

A Retaguarda usa a API da empresa cadastrada na estação. O aplicativo envia o token do colaborador, a empresa e o ambiente. O servidor confere o vínculo antes de encaminhar as operações às rotas administrativas já existentes.

- Os endpoints de identidade, acesso e auditoria ficam em `/api/retaguarda-desktop`. A checagem de prontidão usa a mesma conexão validada pelo Compras e a configuração `SITE_EMPRESA` e `COMPRAS_DESKTOP_ENV`.
- O Pedido manual guarda um rascunho por usuário e loja. A API exige a revisão atual para gravar. O rascunho preserva itens e dados do pedido para conferência e exportação.
- Campanhas guardam a mensagem e o destinatário na empresa. O operador confere a prévia e confirma o envio. O servidor reaproveita a autorização e o envio da Central WhatsApp e registra o resultado da solicitação. A confirmação de entrega continua na Central.
- A importação de produtos preserva a prévia da planilha e o processamento existentes. A Retaguarda consulta o progresso por job autenticado, acessível ao autor. Reiniciar o processo da API encerra o acompanhamento de um job que ainda estiver ativo.
- O download do Aspia continua restrito às contas autorizadas pela rota atual. Os instaladores aparecem no catálogo autenticado.

Verifique a conexão da API com o banco correto antes de configurar o link no executável. O usuário MongoDB usado pelo servidor precisa ter `readWrite` no banco da empresa. A aplicação desktop não recebe credenciais do MongoDB.
