const { notFoundError, validationError } = require("../errors/AppError");
const financialAccountsRepository = require("../repositories/financialAccountsRepository");
const paymentTypesRepository = require("../repositories/paymentTypesRepository");
const repository = require("../repositories/receivablesRepository");
const cashRepository = require("../repositories/cashRepository");
const bankRepository = require("../repositories/bankRepository");
const auditsRepository = require("../repositories/auditsRepository");
const { createCashEntry, createBankEntry } = require("./financialEntriesService");
const {
  buildPaymentTypeResponse,
  isImmediateCashPaymentType,
} = require("../utils/paymentTypeRules");
const { normalizeShortOrIsoDateToIso } = require("../utils/normalizeDate");
const balance = require("../utils/receivableBalance");
const { installmentDue, settleReceipt } = require("../utils/receiptSettlement");

function createReceivablesValidationError(message, statusCode = 400) {
  const error = validationError(message, {
    name: "ReceivablesValidationError",
    code: "RECEIVABLES_VALIDATION_ERROR",
  });
  error.statusCode = statusCode;
  return error;
}

function normalizeUppercaseLabel(value, fallback = null) {
  const normalized = String(value || "").trim();

  if (!normalized) {
    return fallback;
  }

  return normalized.toUpperCase();
}

function normalizeAmount(value, fieldName) {
  const normalized = Number(value);

  if (!Number.isFinite(normalized) || normalized <= 0) {
    throw createReceivablesValidationError(`${fieldName} invalido.`);
  }

  return normalized;
}

function normalizeDate(value, fieldName) {
  if (!value) {
    throw createReceivablesValidationError(`${fieldName} obrigatoria.`);
  }

  const normalized = normalizeShortOrIsoDateToIso(value);

  if (!normalized) {
    throw createReceivablesValidationError(`${fieldName} invalida.`);
  }

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(normalized);

  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 0, 0, 0, 0);
}

function normalizeReceiptDate(value) {
  const normalized = normalizeDate(value, "Data de recebimento");
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  if (normalized.getTime() > today.getTime()) {
    throw createReceivablesValidationError(
      "A data de recebimento nao pode ser futura.",
    );
  }

  return normalized;
}

function normalizeOptionalDate(value, fieldName, options = {}) {
  if (!value) {
    return null;
  }

  const normalized = normalizeShortOrIsoDateToIso(value);

  if (!normalized) {
    throw createReceivablesValidationError(`${fieldName} invalida.`);
  }

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(normalized);

  return new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    options.endOfDay ? 23 : 0,
    options.endOfDay ? 59 : 0,
    options.endOfDay ? 59 : 0,
    options.endOfDay ? 999 : 0,
  );
}

async function getFinancialAccountOrDefault({
  idFinancialAccount,
  fieldName,
  defaultTargetType = "BANK",
  defaultScope = "LOJA",
}) {
  if (idFinancialAccount !== null && idFinancialAccount !== undefined && idFinancialAccount !== "") {
    const normalizedId = Number(idFinancialAccount);

    if (!Number.isInteger(normalizedId) || normalizedId <= 0) {
      throw createReceivablesValidationError(`${fieldName} invalido.`);
    }

    const account = await financialAccountsRepository.getById(normalizedId);

    if (!account || account.active === false) {
      throw createReceivablesValidationError(`${fieldName} invalido.`);
    }

    return account;
  }

  const fallback = await financialAccountsRepository.findDefaultByScopeAndTarget(
    defaultScope,
    defaultTargetType,
  );

  if (!fallback) {
    throw createReceivablesValidationError(`${fieldName} invalido.`);
  }

  return fallback;
}

function resolveDefaultFinancialTargetType(paymentType) {
  const normalizedKind = String(paymentType?.kind || "")
    .trim()
    .toUpperCase();

  if (normalizedKind === "CASH" || normalizedKind === "BOOKLET") {
    return "CASH";
  }

  return "BANK";
}

function getInstallmentFilter(status, dueDate, paidAmount, amount) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const normalizedDueDate = new Date(dueDate);
  normalizedDueDate.setHours(0, 0, 0, 0);

  const openBalance = Number(amount) - Number(paidAmount);

  if (status === "CANCELLED") return "TODAS";
  if (status === "PAID" || openBalance <= 0) return "RECEBIDAS";
  if (normalizedDueDate.getTime() < today.getTime()) return "ATRASADAS";
  if (normalizedDueDate.getTime() === today.getTime()) return "VENCE_HOJE";
  return "A_VENCER";
}

function getStandaloneReceiptFilter() {
  return "RECEBIDAS";
}

function formatInstallmentLabel(installmentNumber, totalInstallments) {
  const current = Number(installmentNumber) || 0;
  const total = Number(totalInstallments) || 0;

  if (current <= 0 || total <= 0) {
    return "-";
  }

  return `${current}/${total}`;
}

function isSameCalendarDay(leftValue, rightValue) {
  if (!leftValue || !rightValue) return false;

  const left = new Date(leftValue);
  const right = new Date(rightValue);

  if (Number.isNaN(left.getTime()) || Number.isNaN(right.getTime())) {
    return false;
  }

  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

function getDateOnlyKey(value) {
  if (!value) return "";

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";

  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate(),
  ).padStart(2, "0")}`;
}

function resolveInstallmentLabel(item) {
  const installmentNumber = Number(item.installmentNumber) || 0;
  const totalInstallments = Number(item.totalInstallments) || 0;
  const paymentType = item.PaymentType || item.PaymentTypes || null;
  const normalizedPaymentType = paymentType ? buildPaymentTypeResponse(paymentType) : null;
  const receivableCreatedAt = item.Receivable?.createdAt || null;
  const installmentDueDate = item.dueDate || null;

  if (
    installmentNumber === 1 &&
    totalInstallments === 1 &&
    normalizedPaymentType &&
    isImmediateCashPaymentType(normalizedPaymentType) &&
    isSameCalendarDay(receivableCreatedAt, installmentDueDate)
  ) {
    return "A VISTA";
  }

  return formatInstallmentLabel(installmentNumber, totalInstallments);
}

function annotateLegacyMixedPaymentLabels(items) {
  const groups = new Map();

  items.forEach((item) => {
    const createdDateKey = getDateOnlyKey(item.receivableCreatedAt);
    const customerKey = Number(item.customerId) || 0;

    if (!customerKey || !createdDateKey) {
      return;
    }

    const groupKey = `${customerKey}|${createdDateKey}`;
    const current = groups.get(groupKey) || [];
    current.push(item);
    groups.set(groupKey, current);
  });

  groups.forEach((groupItems) => {
    const immediateItems = groupItems.filter((item) => {
      if (Number(item.installmentNumber) !== 1 || Number(item.totalInstallments) !== 1) {
        return false;
      }

      if (!item.paymentFlow || item.paymentFlow !== "IMMEDIATE_CASH") {
        return false;
      }

      return isSameCalendarDay(item.receivableCreatedAt, item.dueDate);
    });

    const futureItems = groupItems.filter((item) => {
      if (!item.paymentFlow || item.paymentFlow !== "FUTURE_CUSTOMER") {
        return false;
      }

      return !isSameCalendarDay(item.receivableCreatedAt, item.dueDate);
    });

    if (!immediateItems.length || !futureItems.length) {
      return;
    }

    immediateItems.forEach((item) => {
      item.parcela = "ENTRADA";
    });
  });

  return items;
}

function resolveReceivableOrigin({ debtorType, operatorLabel, supplier, customer }) {
  const supplierName = supplier?.tradeName || supplier?.fullName || null;
  const customerName = normalizeUppercaseLabel(
    customer?.fullName || customer?.companyName,
    null,
  );

  if (debtorType === "CARD_OPERATOR") {
    return {
      originType: "CARD_OPERATOR",
      originName: operatorLabel || "Operadora",
      supplierName,
      customerName,
    };
  }

  if (supplierName) {
    return {
      originType: "SUPPLIER",
      originName: supplierName,
      supplierName,
      customerName,
    };
  }

  return {
    originType: "CUSTOMER",
    originName: customerName || "Cliente",
    supplierName,
    customerName,
  };
}

function normalizePositiveInteger(value, fieldName) {
  const normalized = Number(value);

  if (!Number.isInteger(normalized) || normalized <= 0) {
    throw createReceivablesValidationError(`${fieldName} invalido.`);
  }

  return normalized;
}

function normalizeBoolean(value) {
  if (value === true || value === "true" || value === 1 || value === "1") {
    return true;
  }

  return false;
}

function getReceivableUserId(user) {
  const normalized = Number(user?.id ?? user?.idUser);
  return Number.isInteger(normalized) && normalized > 0 ? normalized : null;
}

function buildReceivableFinancialMovementDescription({
  saleId,
  customerName,
  paymentTypeName,
}) {
  const resolvedCustomerName = normalizeUppercaseLabel(customerName, "CLIENTE");
  const resolvedPaymentTypeName = String(paymentTypeName || "").trim() || null;

  if (saleId) {
    return `Recebimento da venda ${saleId} - ${resolvedCustomerName}`;
  }

  if (resolvedPaymentTypeName) {
    return `Recebimento de ${resolvedCustomerName} via ${resolvedPaymentTypeName}`;
  }

  return `Recebimento de ${resolvedCustomerName}`;
}

function normalizeRequiredText(value, fieldName) {
  const normalized = String(value || "").trim();

  if (!normalized) {
    throw createReceivablesValidationError(`${fieldName} obrigatorio.`);
  }

  return normalized;
}

function buildFinancialAuditHistory(kind, scope, entryId, amount, description, occurredAt) {
  const placeLabel =
    kind === "CASH"
      ? scope === "LOJA"
        ? "CAIXA"
        : "CAIXA PESSOAL"
      : scope === "LOJA"
        ? "BANCO"
        : "BANCO PESSOAL";

  return `EXTORNO de ${placeLabel} do lancamento ${entryId} em ${new Intl.DateTimeFormat(
    "pt-BR",
  ).format(occurredAt)}, valor ${Number(amount || 0).toFixed(2)}, descricao ${description}.`;
}

function resolveInstallmentStatus(installment) {
  const paidAmount = Number(installment.paidAmount || 0);
  const amount = Number(installment.amount || 0);

  if (paidAmount >= amount) {
    return "PAID";
  }

  if (paidAmount > 0) {
    return "PARTIAL";
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const dueDate = new Date(installment.dueDate);
  dueDate.setHours(0, 0, 0, 0);

  return dueDate.getTime() < today.getTime() ? "OVERDUE" : "OPEN";
}

async function reverseReceiptFinancialEntries(paymentReceiptId, reason, userId, transaction) {
  const occurredAt = new Date();
  const [cashEntries, bankEntries] = await Promise.all([
    cashRepository.listEntriesByPaymentReceiptId(paymentReceiptId, transaction),
    bankRepository.listEntriesByPaymentReceiptId(paymentReceiptId, transaction),
  ]);

  let reversedCashEntries = 0;
  let reversedBankEntries = 0;

  for (const entry of cashEntries) {
    if (entry.reversalOfCashEntryId) continue;

    const existingReversal = await cashRepository.findReversalByOriginId(entry.idCashEntry, transaction);
    if (existingReversal) continue;

    await createCashEntry(
      {
        scope: entry.scope,
        movementType: entry.movementType === "IN" ? "OUT" : "IN",
        financialCategoryId: entry.financialCategoryId || null,
        category: entry.FinancialCategory?.description || entry.category,
        description: `ESTORNO - ${entry.description}`,
        amount: Number(entry.amount),
        occurredAt,
        sourceType: "MANUAL",
        saleId: entry.saleId || null,
        paymentReceiptId,
        paymentTypeId: entry.paymentTypeId || null,
        referenceCode: entry.referenceCode || null,
        reversalOfCashEntryId: entry.idCashEntry,
      },
      transaction,
    );

    await auditsRepository.createAudit(
      {
        auditTypeId: 3,
        userId,
        occurredAt,
        history: buildFinancialAuditHistory(
          "CASH",
          entry.scope,
          entry.idCashEntry,
          entry.amount,
          entry.description,
          occurredAt,
        ),
        reason,
      },
      transaction,
    );

    reversedCashEntries += 1;
  }

  for (const entry of bankEntries) {
    if (entry.reversalOfBankEntryId) continue;

    const existingReversal = await bankRepository.findReversalByOriginId(entry.idBankEntry, transaction);
    if (existingReversal) continue;

    await createBankEntry(
      {
        scope: entry.scope,
        movementType: entry.movementType === "IN" ? "OUT" : "IN",
        financialCategoryId: entry.financialCategoryId || null,
        category: entry.FinancialCategory?.description || entry.category,
        description: `ESTORNO - ${entry.description}`,
        accountLabel: entry.accountLabel || "Banco da Loja",
        amount: Number(entry.amount),
        occurredAt,
        sourceType: "MANUAL",
        saleId: entry.saleId || null,
        paymentReceiptId,
        paymentTypeId: entry.paymentTypeId || null,
        referenceCode: entry.referenceCode || null,
        reversalOfBankEntryId: entry.idBankEntry,
      },
      transaction,
    );

    await auditsRepository.createAudit(
      {
        auditTypeId: 4,
        userId,
        occurredAt,
        history: buildFinancialAuditHistory(
          "BANK",
          entry.scope,
          entry.idBankEntry,
          entry.amount,
          entry.description,
          occurredAt,
        ),
        reason,
      },
      transaction,
    );

    reversedBankEntries += 1;
  }

  return {
    reversedCashEntries,
    reversedBankEntries,
  };
}

async function listInstallments({
  status,
  customerId,
  page: rawPage,
  pageSize: rawPageSize,
  startDate: rawStartDate,
  endDate: rawEndDate,
  search: rawSearch,
} = {}) {
  const page = Math.max(1, Number(rawPage) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(rawPageSize) || 10));
  const startDate = normalizeOptionalDate(rawStartDate, "Data inicial");
  const endDate = normalizeOptionalDate(rawEndDate, "Data final", { endOfDay: true });
  const search = rawSearch ? String(rawSearch).trim() : undefined;
  const includeStandaloneReceipts = status === "RECEBIDAS" || status === "TODAS";
  const combinedPageLimit = page * pageSize;
  const installmentsPageSize = includeStandaloneReceipts ? combinedPageLimit : pageSize;
  const installmentsPage = includeStandaloneReceipts ? 1 : page;
  const result = await repository.listInstallments({
    page: installmentsPage,
    pageSize: installmentsPageSize,
    startDate,
    endDate,
    search,
    status,
    customerId,
    sortByDueDate: includeStandaloneReceipts,
  });
  const summary = await repository.summarizeInstallments({
    startDate,
    endDate,
    search,
    status,
    customerId,
  });

  const installmentItems = result.rows
    .map((item) => {
      const customer = item.Receivable?.Customer || item.Receivable?.Customers || null;
      const supplier = item.Receivable?.Supplier || item.Receivable?.Suppliers || null;
      const debtorType = item.Receivable?.debtorType || "CUSTOMER";
      const operatorLabel =
        item.Receivable?.operatorLabel || item.Receivable?.CardTransaction?.operatorLabel || null;
      const paymentType = item.PaymentType || item.PaymentTypes || null;
      const origin = resolveReceivableOrigin({
        debtorType,
        operatorLabel,
        supplier,
        customer,
      });
      const filter = getInstallmentFilter(
        item.status,
        item.dueDate,
        item.paidAmount,
        item.amount,
      );
      const openBalance =
        item.status === "PAID" || item.status === "CANCELLED"
          ? 0
          : Math.max(0, Number(item.amount) - Number(item.paidAmount));
      const normalizedPaymentType = paymentType ? buildPaymentTypeResponse(paymentType) : null;
      const latestReceiptPaidAt =
        typeof item.get === "function"
          ? item.get("latestReceiptPaidAt")
          : item.latestReceiptPaidAt;

      return {
        id: item.idReceivableInstallment,
        receivableId: item.receivableId,
        saleId: item.Receivable?.Sale?.idSale || null,
        receivableCreatedAt: item.Receivable?.createdAt || null,
        customerId: customer?.idCustomer || null,
        supplierId: supplier?.idSupplier || item.Receivable?.supplierId || null,
        debtorType,
        operatorLabel,
        customerName: origin.originName,
        supplierName: origin.supplierName,
        originType: origin.originType,
        originName: origin.originName,
        parcela: resolveInstallmentLabel(item),
        installmentNumber: item.installmentNumber,
        totalInstallments: item.totalInstallments,
        interestBaseDate: item.interestBaseDate || item.dueDate,
        dueDate: item.dueDate,
        status: item.status,
        deletionAuditId: item.deletionAuditId || null,
        waivedAmount: Number(item.waivedAmount || 0),
        filter,
        paymentTypeId: paymentType?.idPaymentType || item.paymentTypeId || null,
        paymentTypeName: paymentType?.desc || null,
        paymentFlow: normalizedPaymentType?.financialFlow || null,
        amount: Number(item.amount),
        paidAmount: Number(item.paidAmount),
        receivedAmount: Number(item.get?.("receivedAmount") ?? item.paidAmount),
        lastPaidAt: latestReceiptPaidAt || null,
        openAmount: openBalance,
      };
    });
  annotateLegacyMixedPaymentLabels(installmentItems);
  const standaloneReceipts = includeStandaloneReceipts
    ? await repository.listStandaloneReceipts({
      startDate,
      endDate,
      search,
      customerId,
      limit: combinedPageLimit,
    })
    : [];
  const standaloneSummary = includeStandaloneReceipts
    ? await repository.summarizeStandaloneReceipts({
      startDate,
      endDate,
      search,
      customerId,
    })
    : { totalReceived: 0 };

  const standaloneItems = standaloneReceipts.map((receipt) => {
    const sale = receipt.Sale || receipt.Sales || null;
    const customer = sale?.Customer || sale?.Customers || null;
    const paymentType = receipt.PaymentType || receipt.PaymentTypes || null;

    return {
      id: -Number(receipt.idPaymentReceipt),
      receivableId: null,
      saleId: sale?.idSale || receipt.saleId || null,
      receivableCreatedAt: sale?.createdAt || receipt.createdAt || null,
      customerId: customer?.idCustomer || sale?.customerId || null,
      supplierId: null,
      debtorType: "CUSTOMER",
      operatorLabel: null,
      customerName: normalizeUppercaseLabel(
        customer?.fullName || customer?.companyName,
        "CLIENTE",
      ),
      supplierName: null,
      originType: "CUSTOMER",
      originName: normalizeUppercaseLabel(
        customer?.fullName || customer?.companyName,
        "CLIENTE",
      ),
      parcela: receipt.receiptType === "ENTRY" ? "ENTRADA" : "A VISTA",
      installmentNumber: null,
      totalInstallments: null,
      dueDate: receipt.paidAt,
      status: "PAID",
      filter: getStandaloneReceiptFilter(),
      paymentTypeId: paymentType?.idPaymentType || receipt.paymentTypeId || null,
      paymentTypeName: paymentType?.desc || null,
      amount: Number(receipt.amount || 0),
      paidAmount: Number(receipt.amount || 0),
      receivedAmount: Number(receipt.amount || 0),
      paymentBreakdown: receipt.paymentBreakdown || null,
      lastPaidAt: receipt.paidAt,
      openAmount: 0,
    };
  });

  const items = includeStandaloneReceipts
    ? [...installmentItems, ...standaloneItems]
      .sort((a, b) => new Date(b.dueDate).getTime() - new Date(a.dueDate).getTime())
      .slice((page - 1) * pageSize, page * pageSize)
    : installmentItems;

  const total = includeStandaloneReceipts
    ? Number(result.count || 0) + Number(standaloneSummary.total || 0)
    : Number(result.count || 0);

  return {
    items,
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    summary: {
      totalOpen: Number(Number(summary.totalOpen || 0).toFixed(2)),
      totalReceived: Number(
        Number((summary.totalReceived || 0) + (standaloneSummary.totalReceived || 0)).toFixed(2),
      ),
    },
  };
}

async function registerReceipt(installmentId, body = {}) {
  const normalizedInstallmentId = Number(installmentId);

  if (!Number.isInteger(normalizedInstallmentId) || normalizedInstallmentId <= 0) {
    throw createReceivablesValidationError("Parcela invalida.");
  }

  const paymentTypeId = Number(body.paymentTypeId);
  if (!Number.isInteger(paymentTypeId) || paymentTypeId <= 0) {
    throw createReceivablesValidationError("Forma de pagamento invalida.");
  }

  const paymentType = await paymentTypesRepository.getPaymentTypeById(paymentTypeId);
  if (!paymentType) {
    throw createReceivablesValidationError("Forma de pagamento invalida.");
  }

  const normalizedPaymentType = buildPaymentTypeResponse(paymentType);
  const amount = normalizeAmount(body.amount, "Valor recebido");
  const paidAt = normalizeReceiptDate(body.paidAt);
  const referenceCode = body.referenceCode ? String(body.referenceCode).trim() : null;
  const discardInterest = normalizeBoolean(body.discardInterest);
  return repository.withLockedInstallment(normalizedInstallmentId, async (installment, items, transaction) => {
    balance.ensureActive(installment);

    if (!installment || !installment.Receivable) {
      throw notFoundError("Parcela nao encontrada.");
    }

    const customerName =
      normalizeUppercaseLabel(
        installment.Receivable?.Customer?.fullName ||
          installment.Receivable?.Customer?.companyName,
        null,
      );
    const saleId = installment.Receivable?.saleId || null;
    const principal = balance.openBalance(installment);
    const settled = settleReceipt({
      amount,
      principal,
      due: installmentDue(principal, installment.interestBaseDate || installment.dueDate, body.paidAt, discardInterest),
      expectedAmountDue: body.expectedAmountDue,
      excessDisposition: body.excessDisposition,
      additionalReason: body.additionalReason,
    });
    const financialAccount = await getFinancialAccountOrDefault({
      fieldName: "Recebido em",
      defaultTargetType: resolveDefaultFinancialTargetType(normalizedPaymentType),
    });

    const created = await repository.registerReceipt(normalizedInstallmentId, {
      paymentTypeId,
      amount: settled.amount,
      paymentBreakdown: settled.breakdown,
      paidAt,
      referenceCode,
      discardInterest,
      financialMovement: {
        target: financialAccount.targetType,
        scope: financialAccount.scope,
        movementType: "IN",
        category: "RECEBIMENTO",
        description: buildReceivableFinancialMovementDescription({
          saleId,
          customerName,
          paymentTypeName: normalizedPaymentType.name,
        }),
        accountLabel: financialAccount.targetType === "BANK" ? financialAccount.desc : null,
        amount: settled.amount,
        occurredAt: paidAt,
        paymentTypeId,
        referenceCode,
        sourceType: "RECEIVABLE_RECEIPT",
      },
    }, transaction);

    if (created === undefined) {
      throw notFoundError("Parcela nao encontrada.");
    }
    if (saleId && settled.breakdown.additionalAmount > 0) {
      await repository.adjustSaleAmount(saleId, settled.breakdown.additionalAmount, transaction);
    }

    return {
      message: "Recebimento registrado com sucesso.",
      receiptId: created.receipt.idPaymentReceipt,
    };
  });
}

async function createReceivable(body = {}) {
  const customerId = normalizePositiveInteger(body.customerId, "Cliente");
  const paymentTypeId = normalizePositiveInteger(body.paymentTypeId, "Forma de pagamento");
  const amount = normalizeAmount(body.amount, "Valor");
  const dueDate = normalizeDate(body.dueDate, "Data de vencimento");

  const [customer, paymentType] = await Promise.all([
    repository.getCustomerById(customerId),
    paymentTypesRepository.getPaymentTypeById(paymentTypeId),
  ]);

  if (!customer) {
    throw createReceivablesValidationError("Cliente invalido.");
  }

  if (!paymentType) {
    throw createReceivablesValidationError("Forma de pagamento invalida.");
  }

  const created = await repository.createManualReceivable({
    customerId,
    paymentTypeId,
    amount,
    dueDate,
  });

  return {
    id: created.installment.idReceivableInstallment,
    message: "Conta a receber criada com sucesso.",
  };
}

async function updateReceivable(installmentId, body = {}) {
  const normalizedInstallmentId = Number(installmentId);
  if (!Number.isInteger(normalizedInstallmentId) || normalizedInstallmentId === 0) {
    throw createReceivablesValidationError("Recebimento invalido.");
  }

  const paymentTypeId = normalizePositiveInteger(body.paymentTypeId, "Forma de pagamento");
  const paymentType = await paymentTypesRepository.getPaymentTypeById(paymentTypeId);
  if (!paymentType) {
    throw createReceivablesValidationError("Forma de pagamento invalida.");
  }

  if (normalizedInstallmentId < 0) {
    const paidAt = normalizeReceiptDate(body.paidAt);
    const updated = await repository.updateStandaloneReceiptDetails(
      Math.abs(normalizedInstallmentId),
      { paymentTypeId, paidAt },
    );

    if (!updated) throw notFoundError("Recebimento nao encontrado.");
    return { message: "Recebimento alterado com sucesso." };
  }

  return repository.withLockedInstallment(normalizedInstallmentId, async (installment, items, transaction) => {
    balance.ensureActive(installment);
    const dueDate = normalizeDate(body.dueDate, "Data de vencimento");

    if (!installment || !installment.Receivable) {
      throw notFoundError("Parcela nao encontrada.");
    }

    const receipts = Array.isArray(installment.PaymentReceipts)
      ? [...installment.PaymentReceipts]
      : [];
    receipts.sort((left, right) => {
      const dateDifference = new Date(right.paidAt).getTime() - new Date(left.paidAt).getTime();
      return dateDifference || Number(right.idPaymentReceipt) - Number(left.idPaymentReceipt);
    });

    await repository.updateInstallment(normalizedInstallmentId, {
      paymentTypeId,
      dueDate,
      ...(receipts.length === 0 ? { interestBaseDate: dueDate } : {}),
    }, transaction);

    if (receipts.length > 0) {
      const paidAt = normalizeReceiptDate(body.paidAt);
      await repository.updatePaymentReceiptDetails(
        receipts[0].idPaymentReceipt,
        { paymentTypeId, paidAt },
        transaction,
      );
    }

    return {
      message: "Conta a receber alterada com sucesso.",
    };
  });
}

async function previewReceivableDeletion(installmentId) {
  const id = normalizePositiveInteger(installmentId, "Parcela");
  return repository.withLockedInstallment(id, (item, items) => balance.deletionPreview(item, items));
}

async function deleteReceivable(installmentId, user, body = {}) {
  const normalizedInstallmentId = normalizePositiveInteger(installmentId, "Parcela");
  const reason = normalizeRequiredText(
    typeof body?.reason === "string" ? body.reason : "",
    "Motivo da exclusão",
  );
  return repository.withLockedInstallment(normalizedInstallmentId, async (installment, items, transaction) => {
    const preview = balance.deletionPreview(installment, items);
    if (typeof body?.previewToken !== "string" || body.previewToken !== preview.previewToken) {
      throw createReceivablesValidationError("Os valores foram atualizados. Confira a simulação e confirme novamente.");
    }
    const customerName =
      normalizeUppercaseLabel(
        installment.Receivable?.Customer?.fullName ||
          installment.Receivable?.Customer?.companyName,
        "CLIENTE",
      );
    const amount = Number(installment.amount || 0).toFixed(2);
    const dueDate = installment.dueDate
      ? new Date(installment.dueDate).toISOString().slice(0, 10).split("-").reverse().join("/")
      : "-";
    const occurredAt = new Date();
    const formattedOccurredAt = new Intl.DateTimeFormat("pt-BR", {
      dateStyle: "short",
      timeStyle: "short",
    }).format(occurredAt);

    const audit = await auditsRepository.createAudit({
      auditTypeId: 1,
      userId: getReceivableUserId(user),
      occurredAt,
      history: `Exclusão da conta a receber ${normalizedInstallmentId} em ${formattedOccurredAt}. Cliente ${customerName}, venda ${preview.saleId || "-"}, parcela ${installment.installmentNumber}/${installment.totalInstallments}, valor de ${amount} com vencimento em ${dueDate}. Recebido preservado: ${preview.paidAmount.toFixed(2)}. Abatimento: ${preview.waivedAmount.toFixed(2)}. Saldo devido: ${preview.openAmountBefore.toFixed(2)} → ${preview.openAmountAfter.toFixed(2)}.`,
      reason,
    }, transaction);
    const values = { status: "CANCELLED", deletionAuditId: audit.idAudit, waivedAmount: preview.waivedAmount };
    await repository.updateInstallment(normalizedInstallmentId, values, transaction);
    const summary = balance.summarize(items.map((item) =>
      Number(item.idReceivableInstallment) === normalizedInstallmentId
        ? { ...item.get({ plain: true }), ...values } : item,
    ));
    await repository.updateReceivable(installment.receivableId, {
      openAmount: summary.openAmount, status: summary.status,
    }, transaction);
    await repository.updateSaleFinancialSummary(preview.saleId, {
      installmentCount: summary.installmentCount,
    }, transaction);

    return {
      message: "Conta a receber excluida com sucesso.",
      ...preview,
    };
  });
}

async function reverseLatestReceipt(installmentId, user, body = {}) {
  const normalizedInstallmentId = normalizePositiveInteger(installmentId, "Parcela");
  const reason = normalizeRequiredText(body.reason, "Motivo");
  return repository.withLockedInstallment(normalizedInstallmentId, async (installment, items, transaction) => {
    balance.ensureActive(installment);

    if (!installment || !installment.Receivable) {
      throw notFoundError("Parcela nao encontrada.");
    }

    const receipts = Array.isArray(installment.PaymentReceipts) ? installment.PaymentReceipts : [];

    if (!receipts.length) {
      throw createReceivablesValidationError("Esta parcela nao possui recebimentos para ajustar.");
    }

    const selectedReceiptId =
      body.paymentReceiptId === null || body.paymentReceiptId === undefined || body.paymentReceiptId === ""
        ? null
        : normalizePositiveInteger(body.paymentReceiptId, "Recebimento");

    const latestReceipt = [...receipts].sort((left, right) => {
      const rightTime = new Date(right.paidAt).getTime();
      const leftTime = new Date(left.paidAt).getTime();

      if (rightTime !== leftTime) {
        return rightTime - leftTime;
      }

      return Number(right.idPaymentReceipt) - Number(left.idPaymentReceipt);
    })[0];

    const targetReceipt = selectedReceiptId
      ? receipts.find((item) => Number(item.idPaymentReceipt) === selectedReceiptId)
      : latestReceipt;

    if (!targetReceipt) {
      throw createReceivablesValidationError("Recebimento nao encontrado para esta parcela.");
    }

    const userId = getReceivableUserId(user);


    const financialResult = await reverseReceiptFinancialEntries(
      targetReceipt.idPaymentReceipt,
      reason,
      userId,
      transaction,
    );

    const principalAmount = Number(targetReceipt.paymentBreakdown?.principalAmount ?? targetReceipt.amount ?? 0);
    const nextPaidAmount = balance.money(Math.max(0, Number(installment.paidAmount || 0) - principalAmount));
    const nextInstallment = {
      ...installment.get({ plain: true }),
      paidAmount: nextPaidAmount,
    };
    const nextInstallmentStatus = resolveInstallmentStatus(nextInstallment);
    const receivable = installment.Receivable;
    const nextOpenAmount = balance.money(Number(receivable.openAmount || 0) + principalAmount);
    const receivableStatus =
      nextOpenAmount <= 0
        ? "PAID"
        : nextOpenAmount < Number(receivable.originalAmount || 0)
          ? "PARTIAL"
          : "OPEN";

    await repository.updateInstallment(normalizedInstallmentId, {
      paidAmount: nextPaidAmount,
      status: nextInstallmentStatus,
    }, transaction);

    await repository.updateReceivable(receivable.idReceivable, {
      openAmount: nextOpenAmount,
      status: receivableStatus,
    }, transaction);

    const additionalAmount = Number(targetReceipt.paymentBreakdown?.additionalAmount || 0);
    if (receivable.saleId && additionalAmount > 0) {
      await repository.adjustSaleAmount(receivable.saleId, -additionalAmount, transaction);
    }
    await repository.deletePaymentReceipt(targetReceipt.idPaymentReceipt, transaction);

    return {
      message: "Baixa ajustada com sucesso.",
      paymentReceiptId: targetReceipt.idPaymentReceipt,
      reversedCashEntries: financialResult.reversedCashEntries,
      reversedBankEntries: financialResult.reversedBankEntries,
    };
  });
}

async function listInstallmentReceipts(installmentId) {
  const normalizedInstallmentId = normalizePositiveInteger(installmentId, "Parcela");
  const installment = await repository.getInstallmentById(normalizedInstallmentId);

  if (!installment || !installment.Receivable) {
    throw notFoundError("Parcela nao encontrada.");
  }

  const receipts = await repository.listInstallmentReceipts(normalizedInstallmentId);

  return {
    installmentId: normalizedInstallmentId,
    receipts: receipts.map((item) => ({
      id: item.idPaymentReceipt,
      amount: Number(item.amount || 0),
      paidAt: item.paidAt,
      referenceCode: item.referenceCode || null,
      receiptType: item.receiptType,
      paymentBreakdown: item.paymentBreakdown || null,
      paymentType: item.PaymentType
        ? {
          id: item.PaymentType.idPaymentType,
          name: item.PaymentType.desc,
        }
        : null,
    })),
  };
}

module.exports = {
  previewReceivableDeletion,
  createReceivablesValidationError,
  listInstallments,
  createReceivable,
  updateReceivable,
  deleteReceivable,
  registerReceipt,
  listInstallmentReceipts,
  reverseLatestReceipt,
};
