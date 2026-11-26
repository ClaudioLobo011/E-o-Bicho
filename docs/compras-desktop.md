# API do E o Bicho Compras

Uma instalação do Compras aponta para a URL HTTPS da API da sua empresa. Cada processo usa o perfil `SITE_EMPRESA`, seu banco MongoDB e sua própria chave de sessão. Defina `COMPRAS_DESKTOP_ENV` como `production` ou `staging` no ambiente efetivo do processo. Na partida, a API verifica o nome do banco e exige a função MongoDB `readWrite` exclusiva nele para habilitar o Compras, inclusive no perfil padrão. O painel web pode continuar operando durante o provisionamento dessa credencial.

O endpoint `GET /api/compras-desktop/identity` retorna identificador da empresa, nome, ambiente e prontidão. A verificação de acesso e as chamadas encaminhadas pelo Compras exigem correspondência de empresa e ambiente e uma conta de colaborador no banco daquele processo. Cada operação mantém as permissões da rota de origem. A troca de vínculo exige `admin` ou `admin_master`. Usuários do site continuam usando as rotas atuais.

Ao trocar o vínculo de uma estação, a API anterior registra quem autorizou a mudança, a origem, o destino e o horário. Depois de gravar a nova configuração no Windows, o aplicativo confirma a operação no registro de auditoria `comprasdesktopbindingchanges`.

Antes de distribuir o instalador em uma loja, valide o endpoint de identidade em HTTPS, uma conta autorizada, o pareamento dos coletores usados no recebimento, uma entrada de NF-e em homologação e uma transferência com comprovação dos dois movimentos de estoque.
