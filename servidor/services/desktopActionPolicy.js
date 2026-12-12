'use strict';

const Setting = require('../models/Setting');
const UserGroup = require('../models/UserGroup');

const catalog = {
  pdv: {
    sale: { view: 'Consultar catálogo e identificação da venda', finish: 'Finalizar venda', price: 'Alterar preço manualmente', discount: 'Aplicar desconto', addition: 'Aplicar acréscimo', seller: 'Alterar vendedor', credit: 'Vender no crediário' },
    orders: { view: 'Consultar comandas e orçamentos', save: 'Criar ou atualizar pedidos', cancel: 'Cancelar comanda', print: 'Imprimir orçamento' },
    appointments: { import: 'Importar atendimentos para cobrança no PDV' },
    delivery: { view: 'Consultar delivery', create: 'Registrar delivery', status: 'Atualizar andamento ou entregador', finish: 'Concluir entrega', cancel: 'Cancelar entrega', print: 'Imprimir comanda de entrega' },
    exchanges: { view: 'Consultar trocas', create: 'Registrar troca', finish: 'Confirmar troca ou devolução', refund: 'Devolver valor ou gerar crédito' },
    transfers: { view: 'Consultar transferências', request: 'Solicitar transferência' },
    history: { view: 'Consultar histórico de vendas', cancel: 'Cancelar venda', print: 'Imprimir ou reimprimir comprovante' },
    cash: { view: 'Consultar caixa atual', open: 'Abrir caixa', entry: 'Registrar entrada de caixa', exit: 'Registrar saída de caixa', shipment: 'Enviar valores', close: 'Fechar caixa', history: 'Consultar fechamentos', print: 'Imprimir fechamento' },
    receivables: { view: 'Consultar recebíveis e saldo', receive: 'Receber parcelas', allocation: 'Distribuir recebimento manualmente' },
    fiscal: { view: 'Consultar fila, notas e XML', issue: 'Emitir ou imprimir documento fiscal manualmente', retry: 'Reprocessar emissão fiscal' },
    printing: { view: 'Consultar fila de impressão', configure: 'Configurar impressora', retry: 'Reprocessar impressão' },
    terminals: { view: 'Consultar terminais e diagnóstico', manage: 'Parear ou revogar terminais', cloud: 'Alterar servidor da nuvem', sync: 'Solicitar sincronização manual' },
    customers: { history: 'Consultar histórico de compras', recontact: 'Consultar e registrar recontato' },
    approvals: { confirm: 'Autorizar operações de outro usuário' },
  },
  agenda: {
    schedule: { view: 'Consultar agenda, profissionais e serviços', create: 'Criar agendamento', edit: 'Editar ou remarcar agendamento', status: 'Avançar etapa do atendimento', reopen: 'Reabrir atendimento finalizado ou editar atendimento pago', cancel: 'Cancelar agendamento', deliveryPrint: 'Imprimir comanda de entrega do atendimento' },
    services: { price: 'Alterar valor de serviço', remove: 'Remover serviço de agendamento' },
    packages: { view: 'Consultar pacote completo', edit: 'Alterar várias ocorrências de um pacote' },
    customers: { view: 'Consultar dados de clientes e pets', create: 'Cadastrar cliente ou pet', edit: 'Editar cadastro e endereço', identity: 'Alterar documento ou vínculo do pet', history: 'Consultar histórico de serviços do pet' },
    reports: { view: 'Consultar relatório por profissional', print: 'Imprimir relatório de atendimentos e comissões' },
    approvals: { confirm: 'Autorizar operações de outro usuário' },
  },
};

const actions = Object.fromEntries(Object.entries(catalog).map(([program, sections]) => [program,
  Object.entries(sections).flatMap(([section, entries]) => Object.entries(entries).map(([action, label]) => ({
    id: `${program}.${section}.${action}`, label,
    approval: !['view', 'history', 'confirm', 'recontact'].includes(action),
    ...(program === 'pdv' && section === 'sale' && ['discount', 'addition'].includes(action) ? { amountLimit: true, percentLimit: true } : {}),
  }))),
]));
const legacyAdjustment = { id: 'pdv.sale.adjustment', label: 'Desconto e acréscimo (regra anterior)', approval: true, amountLimit: true };

const key = (store, group) => `desktop_action_policy:${store}:${group}`;

async function read(store, group) {
  if (!group) return {};
  const settings = await Setting.findOne({ key: key(store, group) }).select('value').lean();
  return settings?.value?.rules || {};
}

async function effective(store, group) {
  if (!group || !await UserGroup.exists({ _id: group, ativo: { $ne: false } })) return {};
  return read(store, group);
}

async function configured(store) {
  return Boolean(await Setting.exists({ key: { $regex: `^desktop_action_policy:${store}:` },
    'value.rules': { $exists: true, $ne: {} } }));
}

async function write(store, group, action, decision, user, limit, limitUnit) {
  const field = `value.rules.${action.replaceAll('.', '_')}`;
  if (decision === 'inherit') {
    await Setting.updateOne({ key: key(store, group) }, { $unset: { [field]: '' } });
  } else {
    await Setting.updateOne({ key: key(store, group) }, { $set: {
      [field]: limit === undefined ? decision : { decision, limit, ...(limitUnit && { limitUnit }) },
      'value.updatedBy': user, 'value.updatedAt': new Date(),
    } }, { upsert: true });
  }
}

function readable(rules) {
  return Object.fromEntries(Object.entries(rules).map(([id, decision]) => [id.replaceAll('_', '.'), decision]));
}

module.exports = { actions, legacyAdjustment, read, effective, configured, write, readable };
