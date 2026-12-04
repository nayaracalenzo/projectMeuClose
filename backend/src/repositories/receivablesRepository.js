const {
  CardTransactions,
  BankEntries,
  CashEntries,
  Customers,
  PaymentReceipts,
  PaymentTypes,
  ReceivableInstallments,
  Receivables,
  Sales,
  Sequelize,
  Suppliers,
  sequelize,
} = require("../models");
const { createBankEntry, createCashEntry } = require("../services/financialEntriesService");
const { Op } = require("sequelize");

async function createReceivableWithInstallments({ receivable, installments, cardTransaction }, transaction) {
  const createdReceivable = await Receivables.create(receivable, { transaction });

  const createdInstallments = await ReceivableInstallments.bulkCreate(
    installments.map((item) => ({
      ...item,
      receivableId: createdReceivable.idReceivable,
    })),
    { transaction }
  );

  const createdCardTransaction = cardTransaction
    ? await CardTransactions.create(
        {
          ...cardTransaction,
          receivableId: createdReceivable.idReceivable,
        },
        { transaction }
      )
    : null;

  return {
    receivable: createdReceivable,
    installments: createdInstallments,
    cardTransaction: createdCardTransaction,
  };
}

async function createStandaloneReceipt(payload, transaction) {
  return PaymentReceipts.create(payload, { transaction });
}

function buildInstallmentsWhere({ startDate, endDate, search } = {}) {
  const where = {};
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const endOfToday = new Date(today);
  endOfToday.setHours(23, 59, 59, 999);

  if (startDate || endDate) {
    where.dueDate = {};

    if (startDate) {
      where.dueDate[Op.gte] = startDate;
    }

    if (endDate) {
      where.dueDate[Op.lte] = endDate;
    }
  }

  if (search) {
    const term = `%${search}%`;
    where[Op.or] = [
      Sequelize.where(Sequelize.cast(Sequelize.col("ReceivableInstallments.installmentNumber"), "TEXT"), {
        [Op.iLike]: term,
      }),
      Sequelize.where(Sequelize.cast(Sequelize.col("ReceivableInstallments.totalInstallments"), "TEXT"), {
        [Op.iLike]: term,
      }),
      Sequelize.where(
        Sequelize.fn(
          "CONCAT",
          Sequelize.cast(Sequelize.col("ReceivableInstallments.installmentNumber"), "TEXT"),
          "/",
          Sequelize.cast(Sequelize.col("ReceivableInstallments.totalInstallments"), "TEXT"),
        ),
        {
          [Op.iLike]: term,
        },
      ),
      {
        "$PaymentType.desc$": {
          [Op.iLike]: term,
        },
      },
      {
        "$Receivable.Customer.fullName$": {
          [Op.iLike]: term,
        },
      },
      {
        "$Receivable.Customer.companyName$": {
          [Op.iLike]: term,
        },
      },
      {
        "$Receivable.Supplier.fullName$": {
          [Op.iLike]: term,
        },
      },
      {
        "$Receivable.Supplier.tradeName$": {
          [Op.iLike]: term,
        },
      },
      {
        "$Receivable.CardTransaction.operatorLabel$": {
          [Op.iLike]: term,
        },
      },
      {
        "$Receivable.operatorLabel$": {
          [Op.iLike]: term,
        },
      },
    ];
  }

  return where;
}

function buildStatusWhere(status, currentWhere = {}) {
  const where = { ...currentWhere };
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const endOfToday = new Date(today);
  endOfToday.setHours(23, 59, 59, 999);
  const dueDate = { ...(where.dueDate || {}) };

  switch (status) {
    case "A_RECEBER":
      where.status = {
        [Op.notIn]: ["PAID", "CANCELLED"],
      };
      break;
    case "RECEBIDAS":
      where.status = "PAID";
      break;
    case "ATRASADAS":
      where.status = {
        [Op.notIn]: ["PAID", "CANCELLED"],
      };
      dueDate[Op.lt] = today;
      where.dueDate = dueDate;
      break;
    case "VENCE_HOJE":
      where.status = {
        [Op.notIn]: ["PAID", "CANCELLED"],
      };
      dueDate[Op.gte] = today;
      dueDate[Op.lte] = endOfToday;
      where.dueDate = dueDate;
      break;
    case "A_VENCER":
      where.status = {
        [Op.notIn]: ["PAID", "CANCELLED"],
      };
      dueDate[Op.gt] = endOfToday;
      where.dueDate = dueDate;
      break;
    default:
      break;
  }

  return where;
}

function buildReceivablesInclude({ customerId, summary = false } = {}) {
  const baseAttributes = summary ? [] : ["idSale"];
  const customerAttributes = summary ? [] : ["idCustomer", "fullName", "companyName"];
  const supplierAttributes = summary ? [] : ["idSupplier", "fullName", "tradeName"];
  const cardTransactionAttributes = summary ? [] : ["operatorLabel"];
  const paymentTypeAttributes = summary ? [] : ["idPaymentType", "desc"];

  const include = [
    {
      model: Receivables,
      attributes: summary ? [] : undefined,
      where:
        customerId && Number(customerId) > 0
          ? {
              customerId: Number(customerId),
            }
          : undefined,
      include: [
        { model: Customers, attributes: customerAttributes },
        { model: Suppliers, attributes: supplierAttributes, required: false },
        {
          model: Sales,
          attributes: baseAttributes,
        },
        { model: CardTransactions, attributes: cardTransactionAttributes, required: false },
      ],
    },
    {
      model: PaymentTypes,
      attributes: paymentTypeAttributes,
      required: false,
    },
  ];

  return include;
}

function buildStandaloneReceiptsWhere({ startDate, endDate, search } = {}) {
  const where = {
    receivableInstallmentId: null,
    receiptType: {
      [Op.in]: ["SALE_FULL", "ENTRY"],
    },
  };

  if (startDate || endDate) {
    where.paidAt = {};
    if (startDate) {
      where.paidAt[Op.gte] = startDate;
    }
    if (endDate) {
      where.paidAt[Op.lte] = endDate;
    }
  }

  if (search) {
    const term = `%${search}%`;
    where[Op.or] = [
      Sequelize.where(Sequelize.cast(Sequelize.col("PaymentReceipts.saleId"), "TEXT"), {
        [Op.iLike]: term,
      }),
      {
        "$PaymentType.desc$": {
          [Op.iLike]: term,
        },
      },
      {
        "$Sale.Customer.fullName$": {
          [Op.iLike]: term,
        },
      },
      {
        "$Sale.Customer.companyName$": {
          [Op.iLike]: term,
        },
      },
      {
        referenceCode: {
          [Op.iLike]: term,
        },
      },
    ];
  }

  return where;
}

async function listInstallments({
  page,
  pageSize,
  startDate,
  endDate,
  search,
  status,
  customerId,
  sortByDueDate = false,
} = {}) {
  const where = buildStatusWhere(status, buildInstallmentsWhere({ startDate, endDate, search }));
  const query = {
    where,
    include: buildReceivablesInclude({ customerId }),
    attributes: {
      include: [
        [
          Sequelize.literal(`(
            SELECT MAX(receipt."paidAt")
            FROM "payment_receipts" AS receipt
            WHERE receipt."receivableInstallmentId" =
              "ReceivableInstallments"."idReceivableInstallment"
          )`),
          "latestReceiptPaidAt",
        ],
        [installmentReceivedAmount, "receivedAmount"],
      ],
    },
    order: sortByDueDate
      ? [["dueDate", "DESC"], ["idReceivableInstallment", "DESC"]]
      : [["idReceivableInstallment", "DESC"]],
    distinct: true,
    subQuery: false,
  };

  if (Number.isInteger(pageSize) && pageSize > 0) {
    query.limit = pageSize;
  }

  if (
    Number.isInteger(page) &&
    page > 0 &&
    Number.isInteger(pageSize) &&
    pageSize > 0
  ) {
    query.offset = (page - 1) * pageSize;
  }

  return ReceivableInstallments.findAndCountAll(query);
}

const installmentReceivedAmount = Sequelize.literal(`
  "ReceivableInstallments"."paidAmount" + COALESCE((
    SELECT SUM(receipt."amount" - (receipt."paymentBreakdown"->>'principalAmount')::numeric)
    FROM "payment_receipts" AS receipt
    WHERE receipt."receivableInstallmentId" = "ReceivableInstallments"."idReceivableInstallment"
      AND receipt."paymentBreakdown" IS NOT NULL
  ), 0)
`);

async function summarizeInstallments({ startDate, endDate, search, status, customerId } = {}) {
  const where = buildStatusWhere(status, buildInstallmentsWhere({ startDate, endDate, search }));

  const [totals] = await ReceivableInstallments.findAll({
    where,
    include: buildReceivablesInclude({ customerId, summary: true }),
    attributes: [
      [sequelize.fn("COALESCE", sequelize.fn("SUM", installmentReceivedAmount), 0), "totalReceived"],
      [
        sequelize.fn(
          "COALESCE",
          sequelize.fn(
            "SUM",
            sequelize.literal(`
              CASE
                WHEN "ReceivableInstallments"."status" = 'PAID' THEN 0
                WHEN "ReceivableInstallments"."status" = 'CANCELLED' THEN 0
                ELSE "ReceivableInstallments"."amount" - "ReceivableInstallments"."paidAmount"
              END
            `),
          ),
          0,
        ),
        "totalOpen",
      ],
    ],
    raw: true,
  });

  return {
    totalReceived: Number(totals?.totalReceived || 0),
    totalOpen: Number(totals?.totalOpen || 0),
  };
}

async function listStandaloneReceipts({ startDate, endDate, search, customerId, limit } = {}) {
  const saleWhere = {
    ...(customerId && Number(customerId) > 0
      ? {
          customerId: Number(customerId),
        }
      : {}),
    status: {
      [Op.ne]: "CANCELLED",
    },
  };

  const query = {
    where: buildStandaloneReceiptsWhere({ startDate, endDate, search }),
    include: [
      {
        model: Sales,
        required: true,
        where: saleWhere,
        include: [
          {
            model: Customers,
            attributes: ["idCustomer", "fullName", "companyName"],
          },
        ],
      },
      {
        model: PaymentTypes,
        attributes: ["idPaymentType", "desc"],
        required: false,
      },
    ],
    order: [["paidAt", "DESC"], ["idPaymentReceipt", "DESC"]],
  };

  if (Number.isInteger(limit) && limit > 0) {
    query.limit = limit;
  }

  return PaymentReceipts.findAll(query);
}

async function summarizeStandaloneReceipts({ startDate, endDate, search, customerId } = {}) {
  const saleWhere = {
    ...(customerId && Number(customerId) > 0
      ? {
          customerId: Number(customerId),
        }
      : {}),
    status: {
      [Op.ne]: "CANCELLED",
    },
  };

  const [totals] = await PaymentReceipts.findAll({
    where: buildStandaloneReceiptsWhere({ startDate, endDate, search }),
    include: [
      {
        model: Sales,
        required: true,
        where: saleWhere,
        attributes: [],
        include: [
          {
            model: Customers,
            attributes: [],
          },
        ],
      },
      {
        model: PaymentTypes,
        attributes: [],
        required: false,
      },
    ],
    attributes: [
      [sequelize.fn("COALESCE", sequelize.fn("SUM", sequelize.col("PaymentReceipts.amount")), 0), "totalReceived"],
      [sequelize.fn("COUNT", sequelize.col("PaymentReceipts.idPaymentReceipt")), "total"],
    ],
    raw: true,
  });

  return {
    totalReceived: Number(totals?.totalReceived || 0),
    total: Number(totals?.total || 0),
  };
}

async function registerReceipt(installmentId, payload, activeTransaction) {
  const execute = async (transaction) => {
    const installment = await ReceivableInstallments.findByPk(installmentId, {
      include: [
        {
          model: Receivables,
          required: true,
        },
      ],
      transaction,
      lock: { level: transaction.LOCK.UPDATE, of: ReceivableInstallments },
    });

    if (!installment) {
      return undefined;
    }

    const receipt = await PaymentReceipts.create(
      {
        saleId: installment.Receivable?.saleId,
        receivableInstallmentId: installment.idReceivableInstallment,
        paymentTypeId: payload.paymentTypeId,
        receiptType: "INSTALLMENT",
        amount: payload.amount,
        paymentBreakdown: payload.paymentBreakdown,
        paidAt: payload.paidAt,
        referenceCode: payload.referenceCode,
      },
      { transaction }
    );

    const principalAmount = Number(payload.paymentBreakdown?.principalAmount ?? payload.amount);
    const nextPaidAmount = Number((Number(installment.paidAmount) + principalAmount).toFixed(2));
    const installmentAmount = Number(installment.amount);
    const installmentStatus =
      nextPaidAmount >= installmentAmount ? "PAID" : nextPaidAmount > 0 ? "PARTIAL" : "OPEN";

    await installment.update(
      {
        paidAmount: nextPaidAmount,
        paymentTypeId: payload.paymentTypeId,
        status: installmentStatus,
        interestBaseDate:
          payload.discardInterest && installmentStatus !== "PAID"
            ? payload.paidAt
            : installment.interestBaseDate || installment.dueDate,
      },
      { transaction }
    );

    const receivable = installment.Receivable;
    const nextOpenAmount = Number(Math.max(0, Number(receivable.openAmount) - principalAmount).toFixed(2));
    const receivableStatus =
      nextOpenAmount === 0 ? "PAID" : nextOpenAmount < Number(receivable.originalAmount) ? "PARTIAL" : "OPEN";

    await receivable.update(
      {
        openAmount: nextOpenAmount,
        status: receivableStatus,
      },
      { transaction }
    );

    if (payload.financialMovement) {
      const movementPayload = {
        ...payload.financialMovement,
        saleId: installment.Receivable?.saleId || null,
        paymentReceiptId: receipt.idPaymentReceipt,
      };

      if (payload.financialMovement.target === "CASH") {
        await createCashEntry(movementPayload, transaction);
      } else {
        await createBankEntry(movementPayload, transaction);
      }
    }

    return {
      receipt,
      installment,
      receivable,
    };
  };
  return activeTransaction ? execute(activeTransaction) : sequelize.transaction(execute);
}

async function getCustomerById(customerId) {
  return Customers.findByPk(customerId);
}

async function getInstallmentById(installmentId, transaction) {
  return ReceivableInstallments.findByPk(installmentId, {
    transaction,
    include: [
      {
        model: Receivables,
        include: [
          {
            model: Customers,
            attributes: ["idCustomer", "fullName", "companyName"],
            required: false,
          },
        ],
      },
      {
        model: PaymentReceipts,
        attributes: [
          "idPaymentReceipt",
          "saleId",
          "receivableInstallmentId",
          "paymentTypeId",
          "receiptType",
          "amount",
          "paymentBreakdown",
          "paidAt",
          "referenceCode",
          "createdAt",
        ],
        required: false,
        include: [
          {
            model: PaymentTypes,
            attributes: ["idPaymentType", "desc"],
            required: false,
          },
        ],
      },
      {
        model: PaymentTypes,
        attributes: ["idPaymentType", "desc"],
        required: false,
      },
    ],
  });
}

async function listInstallmentReceipts(installmentId) {
  return PaymentReceipts.findAll({
    where: {
      receivableInstallmentId: installmentId,
    },
    include: [
      {
        model: PaymentTypes,
        attributes: ["idPaymentType", "desc"],
        required: false,
      },
    ],
    order: [["paidAt", "DESC"], ["idPaymentReceipt", "DESC"]],
  });
}

async function deletePaymentReceipt(idPaymentReceipt, transaction) {
  return PaymentReceipts.destroy({
    where: {
      idPaymentReceipt,
    },
    transaction,
  });
}

async function updatePaymentReceiptDetails(idPaymentReceipt, values, transaction) {
  const receipt = await PaymentReceipts.findByPk(idPaymentReceipt, {
    transaction,
    lock: transaction ? transaction.LOCK.UPDATE : undefined,
  });

  if (!receipt) return undefined;

  await receipt.update(values, { transaction });
  const financialValues = {
    occurredAt: values.paidAt,
    paymentTypeId: values.paymentTypeId,
  };

  await Promise.all([
    CashEntries.update(financialValues, {
      where: { paymentReceiptId: idPaymentReceipt },
      transaction,
    }),
    BankEntries.update(financialValues, {
      where: { paymentReceiptId: idPaymentReceipt },
      transaction,
    }),
  ]);

  return receipt;
}

async function updateStandaloneReceiptDetails(idPaymentReceipt, values) {
  return sequelize.transaction(async (transaction) => {
    const receipt = await PaymentReceipts.findOne({
      where: {
        idPaymentReceipt,
        receivableInstallmentId: null,
      },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    if (!receipt) return undefined;
    return updatePaymentReceiptDetails(idPaymentReceipt, values, transaction);
  });
}

async function updateInstallment(installmentId, values, transaction) {
  return ReceivableInstallments.update(values, {
    where: {
      idReceivableInstallment: installmentId,
    },
    transaction,
  });
}

async function updateReceivable(receivableId, values, transaction) {
  return Receivables.update(values, {
    where: {
      idReceivable: receivableId,
    },
    transaction,
  });
}

async function createManualReceivable(payload) {
  return sequelize.transaction(async (transaction) => {
    const receivable = await Receivables.create(
      {
        saleId: null,
        customerId: payload.customerId,
        supplierId: null,
        debtorType: "CUSTOMER",
        operatorLabel: null,
        originalAmount: payload.amount,
        openAmount: payload.amount,
        status: "OPEN",
      },
      { transaction },
    );

    const installment = await ReceivableInstallments.create(
      {
        receivableId: receivable.idReceivable,
        paymentTypeId: payload.paymentTypeId,
        installmentNumber: 1,
        totalInstallments: 1,
        dueDate: payload.dueDate,
        interestBaseDate: payload.dueDate,
        amount: payload.amount,
        paidAmount: 0,
        status: "OPEN",
      },
      { transaction },
    );

    return {
      receivable,
      installment,
    };
  });
}

// Shared lock order: sale, title, installments. No locks on optional joins.
async function lockSaleFinancials(saleId, transaction) {
  await Sales.findByPk(saleId, { transaction, lock: transaction.LOCK.UPDATE });
  const titles = await Receivables.findAll({
    where: { saleId }, order: [["idReceivable", "ASC"]],
    transaction, lock: transaction.LOCK.UPDATE,
  });
  for (const title of titles) {
    await ReceivableInstallments.findAll({
      where: { receivableId: title.idReceivable }, order: [["idReceivableInstallment", "ASC"]],
      transaction, lock: transaction.LOCK.UPDATE,
    });
  }
}

async function withLockedInstallment(installmentId, callback) {
  return sequelize.transaction(async (transaction) => {
    const initial = await ReceivableInstallments.findByPk(installmentId, { transaction });
    if (!initial) return callback(null, [], transaction);
    const parent = await Receivables.findByPk(initial.receivableId, { transaction });
    if (!parent) return callback(null, [], transaction);
    if (parent.saleId) await lockSaleFinancials(parent.saleId, transaction);
    else await Receivables.findByPk(parent.idReceivable, { transaction, lock: transaction.LOCK.UPDATE });
    const items = await ReceivableInstallments.findAll({
      where: { receivableId: parent.idReceivable }, order: [["idReceivableInstallment", "ASC"]],
      transaction, lock: transaction.LOCK.UPDATE,
    });
    const installment = await getInstallmentById(installmentId, transaction);
    return callback(installment, items, transaction);
  });
}

async function updateSaleFinancialSummary(saleId, values, transaction) {
  if (saleId) await Sales.update(values, { where: { idSale: saleId }, transaction });
}

async function adjustSaleAmount(saleId, amount, transaction) {
  await Sales.increment({ totalAmount: amount, finalAmount: amount }, {
    where: { idSale: saleId },
    transaction,
  });
}

module.exports = {
  adjustSaleAmount,
  createReceivableWithInstallments,
  createStandaloneReceipt,
  getCustomerById,
  getInstallmentById,
  listInstallmentReceipts,
  deletePaymentReceipt,
  updatePaymentReceiptDetails,
  updateStandaloneReceiptDetails,
  listInstallments,
  summarizeInstallments,
  listStandaloneReceipts,
  summarizeStandaloneReceipts,
  createManualReceivable,
  updateInstallment,
  updateReceivable,
  withLockedInstallment,
  lockSaleFinancials,
  updateSaleFinancialSummary,
  registerReceipt,
};
