const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const test = require("node:test");
const vm = require("node:vm");
const balance = require("../src/utils/receivableBalance");

function load(relative, dependencies) {
  const filename = path.resolve(__dirname, relative);
  const localRequire = createRequire(filename);
  const context = { module: { exports: {} }, require: (name) => name in dependencies ? dependencies[name] : localRequire(name) };
  vm.runInNewContext(fs.readFileSync(filename, "utf8"), context, { filename });
  return context.module.exports;
}

function harness({ paid = 300, saleId = 12, second = true, fail = false } = {}) {
  const state = {
    title: { idReceivable: 5, saleId, status: "PARTIAL", openAmount: 1500 - paid },
    items: [{ idReceivableInstallment: 42, receivableId: 5, amount: 1000, paidAmount: paid,
      dueDate: "2026-10-19", installmentNumber: 1, totalInstallments: 2, status: "OPEN", waivedAmount: 0 }],
    audits: [], sale: { finalAmount: 1500, installmentCount: 2 },
    receipts: paid ? [{ amount: paid, idPaymentReceipt: 1, paymentTypeId: 1, paidAt: "2026-09-10" }] : [],
    cashEntries: paid ? [{ amount: paid }] : [],
  };
  if (second) state.items.push({ idReceivableInstallment: 43, receivableId: 5, amount: 500,
    paidAmount: 0, status: "OPEN", dueDate: "2026-11-19", installmentNumber: 2, totalInstallments: 2 });
  const instance = (item) => Object.assign({}, item, { get: () => ({ ...item }) });
  let queue = Promise.resolve();
  const repository = {
    withLockedInstallment: (id, callback) => {
      const run = queue.then(async () => {
        const before = structuredClone(state);
        const item = state.items.find((row) => row.idReceivableInstallment === id);
        const loaded = item ? Object.assign(instance(item), {
          Receivable: { ...state.title, Customer: { fullName: "Cliente teste" } }, PaymentReceipts: state.receipts,
        }) : null;
        try { return await callback(loaded, state.items.map(instance), {}); }
        catch (error) { Object.assign(state, before); throw error; }
      });
      queue = run.catch(() => {});
      return run;
    },
    updateInstallment: async (id, values) => Object.assign(state.items.find((row) => row.idReceivableInstallment === id), values),
    updatePaymentReceiptDetails: async (id, values) => Object.assign(
      state.receipts.find((row) => row.idPaymentReceipt === id),
      values,
    ),
    updateReceivable: async (id, values) => { if (fail) throw Error("database failure"); Object.assign(state.title, values); },
    updateSaleFinancialSummary: async (id, values) => { if (id) Object.assign(state.sale, values); },
    adjustSaleAmount: async (_id, delta) => { state.sale.finalAmount += delta; },
    registerReceipt: async (id, payload) => {
      const item = state.items.find((row) => row.idReceivableInstallment === id);
      const principal = payload.paymentBreakdown.principalAmount;
      const receipt = {
        idPaymentReceipt: 2, amount: payload.amount, paidAt: payload.paidAt,
        paymentBreakdown: payload.paymentBreakdown,
      };
      state.receipts.push(receipt);
      item.paidAmount += principal;
      item.status = item.paidAmount >= item.amount ? "PAID" : "PARTIAL";
      state.title.openAmount -= principal;
      state.cashEntries.push({ idCashEntry: 2, ...payload.financialMovement });
      if (fail) throw Error("database failure");
      return { receipt };
    },
    listInstallmentReceipts: async () => state.receipts,
    getInstallmentById: async () => ({ Receivable: state.title }),
    deletePaymentReceipt: async (id) => { state.receipts = state.receipts.filter((row) => row.idPaymentReceipt !== id); },
  };
  const service = load("../src/services/receivablesService.js", {
    "../models": {}, "../repositories/financialAccountsRepository": {
      findDefaultByScopeAndTarget: async () => ({ scope: "LOJA", targetType: "CASH" }),
    },
    "../repositories/paymentTypesRepository": { getPaymentTypeById: async () => ({ idPaymentType: 1, desc: "DINHEIRO" }) },
    "../repositories/cashRepository": {
      listEntriesByPaymentReceiptId: async (id) => state.cashEntries.filter((entry) => entry.idCashEntry === id),
      findReversalByOriginId: async () => null,
    },
    "../repositories/bankRepository": { listEntriesByPaymentReceiptId: async () => [] },
    "../repositories/auditsRepository": { createAudit: async (audit) => {
      state.audits.push({ ...audit, idAudit: 9 }); return state.audits.at(-1);
    } },
    "./financialEntriesService": { createCashEntry: async (entry) => state.cashEntries.push(entry) },
    "../repositories/receivablesRepository": repository,
  });
  const remove = async () => {
    const preview = await service.previewReceivableDeletion(42);
    return service.deleteReceivable(42, { id: 7 }, { reason: "  Lançamento duplicado  ", previewToken: preview.previewToken });
  };
  return { service, state, remove };
}

const receiptPayment = { paymentTypeId: 1, paidAt: "2026-10-29", amount: 750, expectedAmountDue: 714 };

for (const saleId of [12, null]) {
  for (const excessDisposition of ["CHANGE", "ADDITIONAL"]) {
    test(`parcela ${saleId ? "vinculada" : "avulsa"} registra e estorna ${excessDisposition.toLowerCase()}`, async () => {
      const { service, state } = harness({ saleId });
      const payment = {
        ...receiptPayment,
        excessDisposition,
        ...(excessDisposition === "ADDITIONAL" ? { additionalReason: " Modificação da peça " } : {}),
      };
      await service.registerReceipt(42, payment);
      const additional = excessDisposition === "ADDITIONAL" ? 36 : 0;
      assert.equal(state.items[0].paidAmount, 1000);
      assert.equal(state.title.openAmount, 500);
      assert.equal(state.sale.finalAmount, 1500 + (saleId ? additional : 0));
      assert.equal(state.cashEntries.at(-1).amount, 714 + additional);
      const { receipts } = await service.listInstallmentReceipts(42);
      assert.equal(receipts[0].paymentBreakdown, null);
      assert.deepEqual(receipts[1].paymentBreakdown, {
        deliveredAmount: 750, principalAmount: 700, interestAmount: 14,
        changeAmount: 36 - additional, additionalAmount: additional,
        additionalReason: additional ? "Modificação da peça" : null,
      });
      await assert.rejects(service.registerReceipt(42, payment), { statusCode: 400 });
      await service.reverseLatestReceipt(42, { id: 7 }, { reason: "Teste de estorno" });
      assert.equal(state.title.openAmount, 1200);
      assert.equal(state.items[0].paidAmount, 300);
      assert.equal(state.sale.finalAmount, 1500);
      assert.equal(state.cashEntries.at(-1).movementType, "OUT");
      assert.equal(state.cashEntries.at(-1).amount, 714 + additional);
    });
  }
}

test("valida escolha, motivo e valor devido antes de gravar", async () => {
  const { service, state } = harness();
  await assert.rejects(service.registerReceipt(42, receiptPayment), /excedente/);
  await assert.rejects(service.registerReceipt(42, {
    ...receiptPayment, excessDisposition: "ADDITIONAL", additionalReason: " ",
  }), /motivo/);
  await assert.rejects(service.registerReceipt(42, {
    ...receiptPayment, expectedAmountDue: 700, excessDisposition: "CHANGE",
  }), /valor devido mudou/);
  assert.equal(state.receipts.length, 1);
});

test("falha ao gravar o financeiro preserva a parcela e o valor da venda", async () => {
  const { service, state } = harness({ fail: true });
  await assert.rejects(service.registerReceipt(42, {
    ...receiptPayment, discardInterest: true, expectedAmountDue: 700,
    excessDisposition: "ADDITIONAL", additionalReason: "Ajuste",
  }), /database failure/);
  assert.equal(state.items[0].paidAmount, 300);
  assert.equal(state.receipts.length, 1);
  assert.equal(state.cashEntries.length, 1);
  assert.equal(state.sale.finalAmount, 1500);
});

test("mantém baixa parcial e exata e registra excedente de um centavo sem juros", async () => {
  const { service, state } = harness();
  const payment = { paymentTypeId: 1, paidAt: "2026-10-19", amount: 200 };
  await service.registerReceipt(42, payment);
  assert.equal(state.items[0].paidAmount, 500);
  assert.equal(state.title.openAmount, 1000);

  await service.registerReceipt(42, {
    ...payment, paidAt: "2026-10-29", amount: 500.01, discardInterest: true,
    expectedAmountDue: 500, excessDisposition: "CHANGE",
  });
  assert.equal(state.receipts.at(-1).paymentBreakdown.changeAmount, 0.01);
  assert.equal(state.receipts.at(-1).paymentBreakdown.interestAmount, 0);
  assert.equal(state.title.openAmount, 500);

  await service.registerReceipt(43, { ...payment, amount: 500, expectedAmountDue: 500 });
  assert.equal(state.receipts.at(-1).paymentBreakdown.changeAmount, 0);
  assert.equal(state.title.openAmount, 0);
});

test("partial installment preserves receipts, other installments and original sale value", async () => {
  const { state, remove } = harness();
  const before = structuredClone(state);
  assert.equal((await remove()).waivedAmount, 700);
  assert.equal(state.title.openAmount, 500);
  assert.equal(state.items[0].status, "CANCELLED");
  assert.equal(state.items[0].deletionAuditId, 9);
  assert.equal(state.items[0].amount, 1000);
  assert.equal(state.items[0].paidAmount, 300);
  assert.deepEqual(state.items[1], before.items[1]);
  assert.deepEqual(state.receipts, before.receipts);
  assert.deepEqual(state.cashEntries, before.cashEntries);
  assert.equal(state.sale.finalAmount, 1500);
  assert.equal(state.sale.installmentCount, 1);
  assert.equal(state.audits[0].reason, "Lançamento duplicado");
  assert.equal(state.audits[0].userId, 7);
  assert.match(state.audits[0].history, /em \d{2}\/\d{2}\/\d{4}, \d{2}:\d{2}/);
  assert.match(state.audits[0].history, /vencimento em 19\/10\/2026/);
  assert.match(state.audits[0].history, /Abatimento: 700.00/);
});

test("manual and last sale installment are preserved with zero outstanding balance", async () => {
  for (const saleId of [null, 12]) {
    const { state, remove } = harness({ paid: 0, saleId, second: false });
    await remove();
    assert.equal(state.title.openAmount, 0);
    assert.equal(state.title.status, "CANCELLED");
    assert.equal(state.items.length, 1);
    assert.equal(state.items[0].waivedAmount, 1000);
    if (saleId) assert.equal(state.sale.installmentCount, 0);
  }
});

test("invalid reasons and missing preview block deletion", async () => {
  const { service, state } = harness();
  for (const body of [undefined, null, {}, { reason: "" }, { reason: " \n " }, { reason: 123 }, { reason: {} }, { reason: "teste" }]) {
    await assert.rejects(service.deleteReceivable(42, { id: 7 }, body), { statusCode: 400 });
  }
  assert.equal(state.audits.length, 0);
});

test("paid, cancelled, missing and already excluded installments are blocked", async () => {
  for (const status of ["PAID", "CANCELLED"]) {
    const { state, remove } = harness(); state.items[0].status = status;
    await assert.rejects(remove(), { statusCode: 400 });
  }
  const { remove, state, service } = harness();
  await remove(); await assert.rejects(remove(), { statusCode: 400 });
  assert.equal(state.audits.length, 1);
  await assert.rejects(service.previewReceivableDeletion(999), { statusCode: 404 });
  await assert.rejects(service.reverseLatestReceipt(42, { id: 7 }, { reason: "teste" }), { statusCode: 400 });
  await assert.rejects(service.updateReceivable(42, {}), { statusCode: 400 });
});

test("receipt or sibling change invalidates the preview", async () => {
  for (const index of [0, 1]) {
    const { service, state } = harness();
    const preview = await service.previewReceivableDeletion(42); state.items[index].paidAmount += 100;
    await assert.rejects(service.deleteReceivable(42, { id: 7 }, { reason: "teste", previewToken: preview.previewToken }), { statusCode: 400 });
    assert.equal(state.audits.length, 0);
  }
});

test("editing a received installment preserves customer, status and values", async () => {
  const { service, state } = harness();
  const originalTitle = structuredClone(state.title);
  const originalAmount = state.items[0].amount;
  const originalPaidAmount = state.items[0].paidAmount;

  await service.updateReceivable(42, {
    customerId: 999,
    paymentTypeId: 2,
    amount: 1,
    status: "PAID",
    dueDate: "2026-10-25",
    paidAt: "2026-09-15",
  });

  assert.deepEqual(state.title, originalTitle);
  assert.equal(state.items[0].amount, originalAmount);
  assert.equal(state.items[0].paidAmount, originalPaidAmount);
  assert.equal(state.items[0].status, "OPEN");
  assert.equal(state.items[0].paymentTypeId, 2);
  assert.equal(new Date(state.items[0].dueDate).toISOString().slice(0, 10), "2026-10-25");
  assert.equal(state.receipts[0].paymentTypeId, 2);
  assert.equal(new Date(state.receipts[0].paidAt).toISOString().slice(0, 10), "2026-09-15");
});

test("editing a paid payable sends only editable fields to the repository", async () => {
  let receivedPayableValues = null;
  let receivedPaymentValues = null;
  let receivedFinancialValues = null;
  const service = load("../src/services/payablesService.js", {
    "../repositories/financialAccountsRepository": {},
    "../repositories/financialCategoriesRepository": {
      getCategoryByDescription: async () => ({ idFinancialCategory: 4 }),
    },
    "../repositories/paymentTypesRepository": {
      getPaymentTypeById: async () => ({ idPaymentType: 8, desc: "PIX" }),
    },
    "../repositories/payablesRepository": {
      getPayableForManagement: async () => ({
        idPayable: 7,
        amount: 900,
        openAmount: 0,
        status: "PAID",
        supplierId: 3,
        PayablePayments: [{ idPayablePayment: 11 }],
      }),
      updatePayableForEdit: async (_id, payableValues, paymentValues, financialValues) => {
        receivedPayableValues = payableValues;
        receivedPaymentValues = paymentValues;
        receivedFinancialValues = financialValues;
      },
    },
  });

  await service.updatePayable(7, {
    supplierId: 999,
    amount: 1,
    status: "OPEN",
    description: "ALUGUEL AJUSTADO",
    category: "ALUGUEL",
    dueDate: "2026-10-25",
    paidAt: "2026-09-15",
    plannedPaymentTypeId: 8,
  });

  assert.equal(receivedPayableValues.description, "ALUGUEL AJUSTADO");
  assert.equal(receivedPayableValues.category, "ALUGUEL");
  assert.equal("supplierId" in receivedPayableValues, false);
  assert.equal("amount" in receivedPayableValues, false);
  assert.equal("status" in receivedPayableValues, false);
  assert.equal(receivedPaymentValues.paymentTypeId, 8);
  assert.equal(new Date(receivedPaymentValues.paidAt).toISOString().slice(0, 10), "2026-09-15");
  assert.equal(receivedFinancialValues.financialCategoryId, 4);
});

test("serialized concurrent confirmations create one audit and one write-off", async () => {
  const { service, state } = harness();
  const preview = await service.previewReceivableDeletion(42);
  const body = { reason: "teste", previewToken: preview.previewToken };
  const results = await Promise.allSettled([service.deleteReceivable(42, { id: 7 }, body), service.deleteReceivable(42, { id: 7 }, body)]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(state.audits.length, 1); assert.equal(state.title.openAmount, 500);
});

test("failure rolls back audit and installment changes in the transaction harness", async () => {
  const { state, remove } = harness({ fail: true }); const before = structuredClone(state);
  await assert.rejects(remove(), /database failure/); assert.deepEqual(state, before);
});

test("controller forwards the preview token and reason", async () => {
  const { service, state } = harness(); const preview = await service.previewReceivableDeletion(42);
  const controller = load("../src/controllers/receivablesController.js", { "../services/receivablesService": service });
  const res = { status(code) { assert.equal(code, 200); return this; }, json(body) { return body; } };
  await controller.deleteReceivableController({ params: { installmentId: "42" }, user: { id: 7 }, body: {
    reason: "teste", previewToken: preview.previewToken,
  } }, res, (error) => { throw error; });
  assert.equal(state.audits.length, 1);
});

test("balance summary excludes waived debt without counting it as payment", () => {
  const items = [{ amount: 1000, paidAmount: 300, status: "CANCELLED", deletionAuditId: 9, waivedAmount: 700 },
    { amount: 500, paidAmount: 500, status: "PAID" }];
  assert.equal(balance.openBalance(items[0]), 0);
  assert.deepEqual(balance.summarize(items), { openAmount: 0, waivedAmount: 700, installmentCount: 1, status: "PAID" });
});
