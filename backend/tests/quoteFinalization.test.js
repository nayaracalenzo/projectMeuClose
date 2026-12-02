const assert = require("node:assert/strict");
const fs = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function load(relative, dependencies) {
  const filename = path.resolve(__dirname, relative);
  const localRequire = createRequire(filename);
  const context = {
    module: { exports: {} },
    require: (name) => Object.hasOwn(dependencies, name) ? dependencies[name] : localRequire(name),
  };
  vm.runInNewContext(fs.readFileSync(filename, "utf8"), context, { filename });
  return context.module.exports;
}

function item(description, subtotal) {
  return { itemType: "READY_MADE", description, unitPrice: subtotal, subtotal };
}

function setup() {
  const transaction = { LOCK: { UPDATE: "UPDATE" } };
  const sequelize = {
    transaction: (callback) => callback(transaction),
    getQueryInterface: () => ({ describeTable: async () => ({}) }),
  };
  const state = { products: [], movement: null, receipt: null };
  const write = (callback = () => {}) => async (values, options = values) => {
    assert.equal(options.transaction, transaction);
    return callback(values);
  };
  const saleItem = (values, idSaleItem) => ({
    ...values, idSaleItem, update: write(),
  });
  const sale = {
    idSale: 10, customerId: 2, status: "BUDGET", totalAmount: 1000, finalAmount: 1000,
    SaleItems: [saleItem(item("Peça mantida", 800), 1), saleItem(item("Peça retirada", 200), 2)],
    update: write((values) => Object.assign(sale, values)),
  };
  const financialEntries = { createCashEntry: async (entry, receivedTransaction) => {
    assert.equal(receivedTransaction, transaction);
    state.movement = entry;
  } };
  const repository = load("../src/repositories/salesRepository.js", {
    sequelize: { Op: {} },
    "../models": {
      sequelize,
      Sales: {
        create: write((values) => Object.assign(sale, values)),
        findByPk: write(() => sale),
        findOne: write(() => sale),
      },
      Customers: { findByPk: write(() => ({ fullName: "Cliente teste" })) },
      GarmentReferenceImages: { update: write() },
      SaleBudgetPaymentDrafts: { destroy: write() },
      SaleItems: {
        destroy: write(() => { state.items = []; }),
        bulkCreate: write((rows) => {
          state.items = Array.from(rows, (row, index) => saleItem(row, index + 10));
          return state.items;
        }),
      },
      CustomerMeasurementValues: { destroy: write() },
      CustomerCredits: { update: write() },
      CustomerCreditUsages: { create: write() },
    },
    "./productsRepository": { createProductsFromSale: async (_sale, rows, receivedTransaction) => {
      assert.equal(receivedTransaction, transaction);
      state.products = Array.from(rows, (row) => row.description);
      return rows.map((_, index) => ({ id: index + 20 }));
    } },
    "./receivablesRepository": { createStandaloneReceipt: async (receipt, receivedTransaction) => {
      assert.equal(receivedTransaction, transaction);
      if (receipt.receiptType !== "CUSTOMER_CREDIT") state.receipt = receipt;
      return { idPaymentReceipt: 11 };
    }, createReceivableWithInstallments: async (receivable, receivedTransaction) => {
      assert.equal(receivedTransaction, transaction);
      state.receivable = receivable;
      return receivable;
    } },
    "../services/financialEntriesService": financialEntries,
  });
  repository.lockSaleFinancials = async () => {};
  repository.getSaleById = async () => sale;
  repository.getSaleForItemCancellation = async () => ({
    ...sale, SaleItems: state.items, PaymentReceipts: [state.receipt],
  });
  repository.updateSaleItem = async () => {};
  repository.updateSaleSummary = async (_id, values) => Object.assign(sale, values);
  repository.cancelSale = async () => Object.assign(sale, { status: "CANCELLED" });
  const dependencies = Object.fromEntries(
    ["audits", "bank", "cash", "customerCredits"].map((name) => [`../repositories/${name}Repository`, {}]),
  );
  const service = load("../src/services/salesService.js", {
    ...dependencies,
    "../models": { sequelize },
    "../repositories/salesRepository": repository,
    "../repositories/auditsRepository": { createAudit: async () => {} },
    "../repositories/bankRepository": { listEntriesBySaleId: async () => [] },
    "../repositories/cashRepository": {
      listEntriesBySaleId: async () => [{ idCashEntry: 1, ...state.movement }],
      findReversalByOriginId: async () => null,
    },
    "../repositories/customerCreditsRepository": {
      listActiveCreditsByCustomerId: async () => [{ idCustomerCredit: 1, balanceAmount: 20 }],
      listCreditUsagesBySaleId: async () => [],
      createCustomerCredit: async (credit) => { state.credit = credit; },
    },
    "../repositories/cashSessionsRepository": { findOpenStoreSession: async () => ({ openedAt: new Date() }) },
    "../repositories/paymentTypesRepository": {
      getPaymentTypeById: async (id) => ({ idPaymentType: id, desc: id === 1 ? "DINHEIRO" : "CARNÊ" }),
    },
    "../repositories/financialAccountsRepository": { findDefaultByScopeAndTarget: async () => ({ scope: "LOJA", targetType: "CASH" }) },
    "./financialEntriesService": financialEntries,
  });
  return { service, state, sale };
}

test("finaliza o orçamento com os itens editados e recebe o total atualizado", async () => {
  const { service, state, sale } = setup();
  const response = await service.finalizeSale(10, {
    customerId: 2, items: [item("Peça mantida", 800)],
    totalAmount: 800, finalAmount: 800, paymentTypeId: 1,
  });
  assert.equal(sale.status, "COMPLETED");
  assert.equal(response.id, 10);
  assert.equal(response.itemsCount, 1);
  assert.equal(response.finalAmount, 800);
  assert.deepEqual(state.items.map((row) => row.description), ["Peça mantida"]);
  assert.deepEqual(state.products, ["Peça mantida"]);
  assert.equal(state.receipt.amount, 800);
  assert.equal(state.movement.amount, 800);
});

test("aceita a finalização que envia apenas os dados do pagamento", async () => {
  const { service, state } = setup();
  const response = await service.finalizeSale(10, { paymentTypeId: 1 });
  assert.equal(response.itemsCount, 2);
  assert.equal(state.receipt.amount, 1000);
  assert.equal(state.items, undefined);
});

test("calcula as parcelas pelo total do orçamento editado com desconto", async () => {
  const { service, state } = setup();
  const response = await service.finalizeSale(10, {
    customerId: 2, items: [item("Peça mantida", 800)],
    totalAmount: 800, finalAmount: 750, discountType: "FIXED", discountValue: 50,
    paymentTypeId: 4, installmentCount: 2, dueDate: "2026-12-20",
  });
  assert.equal(response.finalAmount, 750);
  assert.equal(state.receivable.receivable.openAmount, 750);
  assert.equal(state.receivable.installments.length, 2);
  assert.equal(state.receivable.installments[0].amount, 375);
  assert.equal(state.receivable.installments[1].amount, 375);
});

test("impede a finalização com a lista de itens vazia", async () => {
  const { service, state, sale } = setup();
  await assert.rejects(service.finalizeSale(10, { items: [], customerId: 2 }), { statusCode: 400 });
  assert.equal(sale.status, "BUDGET");
  assert.equal(state.receipt, null);
});

for (const choice of ["CHANGE", "ADDITIONAL"]) {
  test(`venda à vista com crédito registra ${choice.toLowerCase()} pelo saldo em dinheiro`, async () => {
    const { service, state } = setup();
    const result = await service.finalizeSale(10, {
      customerId: 2, items: [item("Peça mantida", 105)], totalAmount: 105, finalAmount: 100,
      discountType: "FIXED", discountValue: 5, useCustomerCredit: true, customerCreditAmount: 20,
      paymentTypeId: 1,
      cashSettlement: {
        amount: 100, expectedAmountDue: 80, excessDisposition: choice,
        ...(choice === "ADDITIONAL" ? { additionalReason: "Ajuste na produção" } : {}),
      },
    });
    const additional = choice === "ADDITIONAL" ? 20 : 0;
    assert.equal(result.finalAmount, 100 + additional);
    assert.equal(result.totalAmount, 105 + additional);
    assert.equal(result.paymentPreview.remainingAmount, 0);
    assert.equal(state.movement.amount, 80 + additional);
    assert.equal(state.receipt.paymentBreakdown.deliveredAmount, 100);
    assert.equal(state.receipt.paymentBreakdown.changeAmount, 20 - additional);
    assert.equal(state.receipt.paymentBreakdown.additionalAmount, additional);
  });
}

const cashSale = {
  customerId: 2, items: [item("Peça mantida", 80), item("Peça retirada", 25)],
  totalAmount: 105, finalAmount: 100, discountType: "FIXED", discountValue: 5, paymentTypeId: 1,
  cashSettlement: { amount: 120, expectedAmountDue: 100, excessDisposition: "ADDITIONAL", additionalReason: "Ajuste" },
};

test("venda direta com adicional estorna todo o caixa no cancelamento integral", async () => {
  const { service, state } = setup();
  const created = await service.createSale(cashSale);
  assert.equal(created.finalAmount, 120);
  assert.equal(created.totalAmount, 125);
  const cancelled = await service.cancelSale(10, { id: 7 }, { reason: "Teste" });
  assert.equal(cancelled.status, "CANCELLED");
  assert.equal(state.movement.movementType, "OUT");
  assert.equal(state.movement.amount, 120);
});

test("cancelar uma peça preserva o desconto e o adicional no valor da venda", async () => {
  const { service, state, sale } = setup();
  await service.finalizeSale(10, cashSale);
  const itemId = state.items[1].idSaleItem;
  const result = await service.cancelSaleItem(10, itemId, { id: 7 }, {
    reason: "Teste", financialResolution: "CREDIT",
  });
  assert.equal(result.nextFinalAmount, 95);
  assert.equal(sale.totalAmount, 100);
  assert.equal(sale.discountValue, 5);
  assert.equal(state.credit.originalAmount, 25);
});
