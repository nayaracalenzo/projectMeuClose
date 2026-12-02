const {
  CardTransactions,
  CustomerMeasurementValues,
  Customers,
  CustomerCredits,
  CustomerCreditUsages,
  Employees,
  CashEntries,
  BankEntries,
  MeasurementDefinitions,
  PaymentReceipts,
  PaymentTypes,
  FinancialAccounts,
  GarmentReferenceImages,
  Products,
  ReceivableInstallments,
  Receivables,
  SaleBudgetPaymentDrafts,
  SaleItems,
  Sales,
  Status,
  Suppliers,
  Users,
  sequelize,
} = require("../models");
const { Op } = require("sequelize");
const { validationError } = require("../errors/AppError");
const { createBankEntry, createCashEntry } = require("../services/financialEntriesService");
const productsRepository = require("./productsRepository");
const receivablesRepository = require("./receivablesRepository");

let hasSaleBudgetPaymentDraftsTableCache = null;
const UNLINKED_IMAGE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

function hasConditions(value) {
  return Reflect.ownKeys(value || {}).length > 0;
}

async function hasSaleBudgetPaymentDraftsTable(transaction) {
  if (hasSaleBudgetPaymentDraftsTableCache !== null) {
    return hasSaleBudgetPaymentDraftsTableCache;
  }

  try {
    await sequelize.getQueryInterface().describeTable("sale_budget_payment_drafts", {
      transaction,
    });
    hasSaleBudgetPaymentDraftsTableCache = true;
  } catch (error) {
    hasSaleBudgetPaymentDraftsTableCache = false;
  }

  return hasSaleBudgetPaymentDraftsTableCache;
}

function buildSaleBudgetPaymentDraftInclude() {
  return {
    model: SaleBudgetPaymentDrafts,
    required: false,
    include: [
      {
        model: PaymentTypes,
        as: "PaymentType",
        attributes: ["idPaymentType", "desc"],
        required: false,
      },
      {
        model: PaymentTypes,
        as: "EntryPaymentType",
        attributes: ["idPaymentType", "desc"],
        required: false,
      },
      {
        model: FinancialAccounts,
        as: "ReceiptFinancialAccount",
        attributes: ["idFinancialAccount", "desc", "scope", "targetType"],
        required: false,
      },
      {
        model: FinancialAccounts,
        as: "EntryFinancialAccount",
        attributes: ["idFinancialAccount", "desc", "scope", "targetType"],
        required: false,
      },
    ],
  };
}

function buildLegacyCompletedSignalSql() {
  return `
    (
      "Sales"."paymentTypeId" IS NOT NULL
      OR EXISTS (
        SELECT 1
        FROM "payment_receipts" AS pr
        WHERE pr."saleId" = "Sales"."idSale"
      )
      OR EXISTS (
        SELECT 1
        FROM "receivables" AS r
        WHERE r."saleId" = "Sales"."idSale"
      )
      OR EXISTS (
        SELECT 1
        FROM "card_transactions" AS ct
        WHERE ct."saleId" = "Sales"."idSale"
      )
    )
  `;
}

function buildLegacyCompletedSignal() {
  return sequelize.literal(buildLegacyCompletedSignalSql());
}

function buildStatusWhere(status) {
  if (!status) {
    return {};
  }

  const legacyCompletedSignal = buildLegacyCompletedSignal();

  if (status === "COMPLETED") {
    return {
      [Op.or]: [
        { status: "COMPLETED" },
        {
          [Op.and]: [{ status: "BUDGET" }, legacyCompletedSignal],
        },
      ],
    };
  }

  if (status === "BUDGET") {
    return {
      [Op.and]: [{ status: "BUDGET" }, sequelize.literal(`NOT ${buildLegacyCompletedSignalSql()}`)],
    };
  }

  if (status === "NON_BUDGET") {
    return {
      [Op.or]: [
        { status: { [Op.ne]: "BUDGET" } },
        {
          [Op.and]: [{ status: "BUDGET" }, buildLegacyCompletedSignal()],
        },
      ],
    };
  }

  return { status };
}

function buildSaleFinancialMovementDescription(movement, saleId, customerName) {
  if (movement?.sourceType !== "SALE_RECEIPT" && movement?.category !== "VENDA") {
    return movement?.description;
  }

  const resolvedCustomerName = String(customerName || "").trim() || "Cliente";

  return `Recebimento da venda ${saleId} - ${resolvedCustomerName}`;
}

function getReferenceImageIds(item) {
  const images = item?.metadata?.referenceImages;

  if (!Array.isArray(images)) {
    return [];
  }

  return images
    .map((image) => Number(image?.id))
    .filter((id) => Number.isInteger(id) && id > 0);
}

async function linkReferenceImagesToItems(items, createdItems, transaction) {
  for (const [index, createdItem] of createdItems.entries()) {
    const imageIds = getReferenceImageIds(items[index]);

    if (!imageIds.length) {
      continue;
    }

    await GarmentReferenceImages.update(
      {
        saleItemId: createdItem.idSaleItem,
        expiresAt: null,
      },
      {
        where: {
          idGarmentReferenceImage: imageIds,
          [Op.or]: [
            { saleItemId: null },
            { saleItemId: createdItem.idSaleItem },
          ],
        },
        transaction,
      },
    );
  }
}

async function createSale({
  sale,
  items,
  customerMeasurements,
  budgetPaymentDraft,
  entryReceipt,
  additionalReceipts = [],
  customerCreditUsages = [],
  receivable,
  financialMovements,
  createProducts = true,
}) {
  return sequelize.transaction(async (transaction) => {
    const canUseBudgetPaymentDrafts = await hasSaleBudgetPaymentDraftsTable(transaction);
    const createdSale = await Sales.create(sale, { transaction });
    const customer = createdSale.customerId
      ? await Customers.findByPk(createdSale.customerId, {
          attributes: ["fullName", "companyName"],
          transaction,
        })
      : null;
    const customerName = customer?.fullName || customer?.companyName || null;
    const createdProducts = createProducts
      ? await productsRepository.createProductsFromSale(
          createdSale,
          items,
          transaction,
        )
      : [];

    const createdItems = await SaleItems.bulkCreate(
      items.map((item, index) => ({
        ...item,
        saleId: createdSale.idSale,
        productId: createProducts ? createdProducts[index]?.id || null : null,
      })),
      { transaction }
    );

    await linkReferenceImagesToItems(items, createdItems, transaction);

    let createdMeasurements = [];
    let createdBudgetPaymentDraft = null;

    if (customerMeasurements.length) {
      createdMeasurements = await CustomerMeasurementValues.bulkCreate(
        customerMeasurements.map((measurement) => ({
          ...measurement,
          customerId: createdSale.customerId,
          saleId: createdSale.idSale,
        })),
        { transaction }
      );
    }

    if (canUseBudgetPaymentDrafts && budgetPaymentDraft) {
      createdBudgetPaymentDraft = await SaleBudgetPaymentDrafts.create(
        {
          saleId: createdSale.idSale,
          ...budgetPaymentDraft,
        },
        { transaction },
      );
    }

    let createdReceivable = null;
    let createdEntryReceipt = null;
    const createdAdditionalReceipts = [];

    if (entryReceipt) {
      createdEntryReceipt = await receivablesRepository.createStandaloneReceipt(
        {
          saleId: createdSale.idSale,
          receivableInstallmentId: null,
          paymentTypeId: entryReceipt.paymentTypeId,
          receiptType: entryReceipt.receiptType,
          amount: entryReceipt.amount,
          paymentBreakdown: entryReceipt.paymentBreakdown,
          paidAt: entryReceipt.paidAt,
          referenceCode: entryReceipt.referenceCode,
        },
        transaction
      );
    }

    if (Array.isArray(additionalReceipts) && additionalReceipts.length) {
      for (const receipt of additionalReceipts) {
        const createdReceipt = await receivablesRepository.createStandaloneReceipt(
          {
            saleId: createdSale.idSale,
            receivableInstallmentId: null,
            paymentTypeId: receipt.paymentTypeId || null,
            receiptType: receipt.receiptType,
            amount: receipt.amount,
            paidAt: receipt.paidAt,
            referenceCode: receipt.referenceCode || null,
          },
          transaction,
        );
        createdAdditionalReceipts.push(createdReceipt);
      }
    }

    if (Array.isArray(customerCreditUsages) && customerCreditUsages.length) {
      const creditReceipt = createdAdditionalReceipts.find(
        (item) => item.receiptType === "CUSTOMER_CREDIT",
      );

      for (const usage of customerCreditUsages) {
        await CustomerCredits.update(
          {
            balanceAmount: usage.nextBalanceAmount,
            status: usage.nextStatus,
          },
          {
            where: {
              idCustomerCredit: usage.customerCreditId,
            },
            transaction,
          },
        );

        await CustomerCreditUsages.create(
          {
            customerCreditId: usage.customerCreditId,
            saleId: createdSale.idSale,
            paymentReceiptId: creditReceipt?.idPaymentReceipt || null,
            amount: usage.amount,
          },
          { transaction },
        );
      }
    }

    if (Array.isArray(financialMovements) && financialMovements.length) {
      for (const movement of financialMovements) {
        const payload = {
          ...movement,
          description: buildSaleFinancialMovementDescription(
            movement,
            createdSale.idSale,
            customerName,
          ),
          saleId: createdSale.idSale,
          paymentReceiptId: createdEntryReceipt?.idPaymentReceipt || null,
        };

        if (movement.target === "CASH") {
          await createCashEntry(payload, transaction);
          continue;
        }

        await createBankEntry(payload, transaction);
      }
    }

    if (receivable) {
      createdReceivable = await receivablesRepository.createReceivableWithInstallments(
        {
          receivable: {
            saleId: createdSale.idSale,
            customerId: receivable.customerId,
            originalAmount: receivable.originalAmount,
            openAmount: receivable.originalAmount,
            status: "OPEN",
            debtorType: receivable.debtorType,
            operatorLabel: receivable.operatorLabel,
          },
          installments: receivable.installments,
          cardTransaction: receivable.cardTransaction
            ? {
                ...receivable.cardTransaction,
                saleId: createdSale.idSale,
              }
            : null,
        },
        transaction
      );
    }

    return {
      sale: createdSale,
      products: createdProducts,
      items: createdItems,
      measurements: createdMeasurements,
      budgetPaymentDraft: createdBudgetPaymentDraft,
      entryReceipt: createdEntryReceipt,
      additionalReceipts: createdAdditionalReceipts,
      receivable: createdReceivable,
    };
  });
}

async function getSaleForFinalization(idSale, transaction) {
  if (transaction) {
    // Read the item list after acquiring the sale lock so a concurrent edit is visible.
    const lockedSale = await Sales.findByPk(idSale, {
      attributes: ["idSale"],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!lockedSale) return null;
  }

  const include = [
    {
      model: SaleItems,
      attributes: [
        "idSaleItem",
        "itemType",
        "description",
        "quantity",
        "unitPrice",
        "discountType",
        "discountValue",
        "subtotal",
        "metadata",
      ],
    },
    {
      model: PaymentReceipts,
      attributes: ["idPaymentReceipt"],
    },
    {
      model: Receivables,
      attributes: ["idReceivable"],
    },
    {
      model: CardTransactions,
      attributes: ["idCardTransaction"],
    },
    {
      model: Customers,
      attributes: ["idCustomer", "fullName", "companyName"],
    },
  ];

  if (await hasSaleBudgetPaymentDraftsTable(transaction)) {
    include.push(buildSaleBudgetPaymentDraftInclude());
  }

  return Sales.findOne({
    where: {
      idSale,
    },
    include,
    transaction,
  });
}

async function replaceQuoteItemsAndMeasurements(existingSale, items, customerMeasurements, transaction) {
  const previousItemIds = (existingSale.SaleItems || []).map((item) => item.idSaleItem);
  if (previousItemIds.length) {
    await GarmentReferenceImages.update(
      {
        saleItemId: null,
        expiresAt: new Date(Date.now() + UNLINKED_IMAGE_RETENTION_MS),
      },
      {
        where: { saleItemId: previousItemIds },
        transaction,
      },
    );
  }

  await SaleItems.destroy({
    where: { saleId: existingSale.idSale },
    transaction,
  });

  await CustomerMeasurementValues.destroy({
    where: { saleId: existingSale.idSale },
    transaction,
  });

  const createdItems = await SaleItems.bulkCreate(
    items.map((item) => ({
      ...item,
      saleId: existingSale.idSale,
      productId: null,
    })),
    { transaction },
  );

  await linkReferenceImagesToItems(items, createdItems, transaction);

  let createdMeasurements = [];

  if (customerMeasurements.length) {
    createdMeasurements = await CustomerMeasurementValues.bulkCreate(
      customerMeasurements.map((measurement) => ({
        ...measurement,
        customerId: existingSale.customerId,
        saleId: existingSale.idSale,
      })),
      { transaction },
    );
  }

  return { items: createdItems, measurements: createdMeasurements };
}

async function updateQuote(
  idSale,
  {
    sale,
    items,
    customerMeasurements,
    budgetPaymentDraft,
  },
) {
  return sequelize.transaction(async (transaction) => {
    const canUseBudgetPaymentDrafts = await hasSaleBudgetPaymentDraftsTable(transaction);
    const existingSale = await getSaleForFinalization(idSale, transaction);

    if (!existingSale) {
      return null;
    }

    if (existingSale.status !== "BUDGET") {
      throw validationError("Somente orçamentos em aberto podem ser alterados.");
    }

    await existingSale.update(sale, { transaction });
    const quoteDetails = await replaceQuoteItemsAndMeasurements(
      existingSale, items, customerMeasurements, transaction,
    );
    let createdBudgetPaymentDraft = null;

    if (canUseBudgetPaymentDrafts) {
      const existingDraft = await SaleBudgetPaymentDrafts.findOne({
        where: { saleId: existingSale.idSale },
        transaction,
      });

      if (budgetPaymentDraft) {
        if (existingDraft) {
          await existingDraft.update(budgetPaymentDraft, { transaction });
          createdBudgetPaymentDraft = existingDraft;
        } else {
          createdBudgetPaymentDraft = await SaleBudgetPaymentDrafts.create(
            {
              saleId: existingSale.idSale,
              ...budgetPaymentDraft,
            },
            { transaction },
          );
        }
      } else if (existingDraft) {
        await existingDraft.destroy({ transaction });
      }
    }

    return {
      sale: existingSale,
      ...quoteDetails,
      budgetPaymentDraft: createdBudgetPaymentDraft,
    };
  });
}

async function updateCompletedSaleStructure(
  idSale,
  {
    sale,
    items,
    customerMeasurements,
  },
) {
  return sequelize.transaction(async (transaction) => {
    const existingSale = await getSaleForFinalization(idSale, transaction);

    if (!existingSale) {
      return null;
    }

    await existingSale.update(sale, { transaction });

    const existingItems = Array.isArray(existingSale.SaleItems) ? existingSale.SaleItems : [];

    for (const [index, saleItem] of existingItems.entries()) {
      const nextItem = items[index];

      await saleItem.update(
        {
          ...nextItem,
          productId: saleItem.productId || null,
        },
        { transaction },
      );

      await GarmentReferenceImages.update(
        {
          saleItemId: null,
          expiresAt: new Date(Date.now() + UNLINKED_IMAGE_RETENTION_MS),
        },
        {
          where: { saleItemId: saleItem.idSaleItem },
          transaction,
        },
      );

      await linkReferenceImagesToItems([nextItem], [saleItem], transaction);

      if (saleItem.productId) {
        await productsRepository.syncProductFromSaleItem(
          saleItem.productId,
          existingSale.customerId,
          nextItem,
          transaction,
        );
      }
    }

    await productsRepository.saveMeasurementValuesBySaleId(
      existingSale.idSale,
      existingSale.customerId,
      customerMeasurements,
      transaction,
    );

    return {
      sale: existingSale,
      items: existingItems,
      measurements: customerMeasurements,
    };
  });
}

async function updateSaleCustomer(idSale, customerId) {
  return sequelize.transaction(async (transaction) => {
    const existingSale = await getSaleForFinalization(idSale, transaction);

    if (!existingSale) {
      return null;
    }

    await existingSale.update(
      {
        customerId,
      },
      { transaction },
    );

    await CustomerMeasurementValues.update(
      {
        customerId,
      },
      {
        where: {
          saleId: existingSale.idSale,
        },
        transaction,
      },
    );

    await CustomerCredits.update(
      {
        customerId,
      },
      {
        where: {
          saleId: existingSale.idSale,
        },
        transaction,
      },
    );

    const productIds = Array.isArray(existingSale.SaleItems)
      ? existingSale.SaleItems.map((item) => Number(item.productId) || null).filter(Boolean)
      : [];

    if (productIds.length) {
      await Products.update(
        {
          customerId,
        },
        {
          where: {
            id: productIds,
          },
          transaction,
        },
      );
    }

    const receivable = existingSale.Receivable || existingSale.Receivables || null;

    if (receivable && receivable.debtorType === "CUSTOMER") {
      await receivable.update(
        {
          customerId,
        },
        { transaction },
      );
    }

    return getSaleById(existingSale.idSale);
  });
}

async function deleteQuote(idSale) {
  return sequelize.transaction(async (transaction) => {
    const canUseBudgetPaymentDrafts = await hasSaleBudgetPaymentDraftsTable(transaction);
    const existingSale = await getSaleForFinalization(idSale, transaction);

    if (!existingSale) {
      return null;
    }

    if (existingSale.status !== "BUDGET") {
      throw validationError("Somente orçamentos em aberto podem ser descartados.");
    }

    await CustomerMeasurementValues.destroy({
      where: { saleId: existingSale.idSale },
      transaction,
    });

    const saleItemIds = (existingSale.SaleItems || []).map((item) => item.idSaleItem);
    if (saleItemIds.length) {
      await GarmentReferenceImages.destroy({
        where: { saleItemId: saleItemIds },
        transaction,
      });
    }

    await SaleItems.destroy({
      where: { saleId: existingSale.idSale },
      transaction,
    });

    if (canUseBudgetPaymentDrafts) {
      await SaleBudgetPaymentDrafts.destroy({
        where: { saleId: existingSale.idSale },
        transaction,
      });
    }

    await existingSale.destroy({ transaction });

    return existingSale;
  });
}

async function finalizeSale(
  existingSale,
  {
    sale,
    quoteDetails,
    entryReceipt,
    additionalReceipts = [],
    customerCreditUsages = [],
    receivable,
    financialMovements,
  },
  transaction,
) {
  const canUseBudgetPaymentDrafts = await hasSaleBudgetPaymentDraftsTable(transaction);
  const customerChanged =
    sale.customerId !== undefined &&
    Number(sale.customerId) !== Number(existingSale.customerId);
  await existingSale.update(sale, { transaction });

  if (canUseBudgetPaymentDrafts) {
    await SaleBudgetPaymentDrafts.destroy({
      where: { saleId: existingSale.idSale },
      transaction,
    });
  }

  const updatedDetails = quoteDetails
    ? await replaceQuoteItemsAndMeasurements(
        existingSale, quoteDetails.items, quoteDetails.customerMeasurements, transaction,
      )
    : null;
  const saleItems = updatedDetails?.items || existingSale.SaleItems || [];
  const createdProducts = saleItems.length
    ? await productsRepository.createProductsFromSale(existingSale, saleItems, transaction)
    : [];

  for (const [index, saleItem] of saleItems.entries()) {
    await saleItem.update(
      {
        productId: createdProducts[index]?.id || null,
      },
      { transaction },
    );
  }

  let createdReceivable = null;
  let createdEntryReceipt = null;
  const createdAdditionalReceipts = [];

  if (entryReceipt) {
    createdEntryReceipt = await receivablesRepository.createStandaloneReceipt(
      {
        saleId: existingSale.idSale,
        receivableInstallmentId: null,
        paymentTypeId: entryReceipt.paymentTypeId,
        receiptType: entryReceipt.receiptType,
        amount: entryReceipt.amount,
        paymentBreakdown: entryReceipt.paymentBreakdown,
        paidAt: entryReceipt.paidAt,
        referenceCode: entryReceipt.referenceCode,
      },
      transaction,
    );
  }

  if (Array.isArray(additionalReceipts) && additionalReceipts.length) {
    for (const receipt of additionalReceipts) {
      const createdReceipt = await receivablesRepository.createStandaloneReceipt(
        {
          saleId: existingSale.idSale,
          receivableInstallmentId: null,
          paymentTypeId: receipt.paymentTypeId || null,
          receiptType: receipt.receiptType,
          amount: receipt.amount,
          paidAt: receipt.paidAt,
          referenceCode: receipt.referenceCode || null,
        },
        transaction,
      );
      createdAdditionalReceipts.push(createdReceipt);
    }
  }

  if (Array.isArray(customerCreditUsages) && customerCreditUsages.length) {
    const creditReceipt = createdAdditionalReceipts.find(
      (item) => item.receiptType === "CUSTOMER_CREDIT",
    );

    for (const usage of customerCreditUsages) {
      await CustomerCredits.update(
        {
          balanceAmount: usage.nextBalanceAmount,
          status: usage.nextStatus,
        },
        {
          where: {
            idCustomerCredit: usage.customerCreditId,
          },
          transaction,
        },
      );

      await CustomerCreditUsages.create(
        {
          customerCreditId: usage.customerCreditId,
          saleId: existingSale.idSale,
          paymentReceiptId: creditReceipt?.idPaymentReceipt || null,
          amount: usage.amount,
        },
        { transaction },
      );
    }
  }

  if (Array.isArray(financialMovements) && financialMovements.length) {
    const customer = customerChanged
      ? await Customers.findByPk(existingSale.customerId, { transaction })
      : existingSale.Customer;
    const customerName = customer?.fullName || customer?.companyName || null;

    for (const movement of financialMovements) {
      const payload = {
        ...movement,
        description: buildSaleFinancialMovementDescription(
          movement,
          existingSale.idSale,
          customerName,
        ),
        saleId: existingSale.idSale,
        paymentReceiptId: createdEntryReceipt?.idPaymentReceipt || null,
      };

      if (movement.target === "CASH") {
        await createCashEntry(payload, transaction);
        continue;
      }

      await createBankEntry(payload, transaction);
    }
  }

  if (receivable) {
    createdReceivable = await receivablesRepository.createReceivableWithInstallments(
      {
        receivable: {
          saleId: existingSale.idSale,
          customerId: receivable.customerId,
          originalAmount: receivable.originalAmount,
          openAmount: receivable.originalAmount,
          status: "OPEN",
          debtorType: receivable.debtorType,
          operatorLabel: receivable.operatorLabel,
        },
        installments: receivable.installments,
        cardTransaction: receivable.cardTransaction
          ? {
              ...receivable.cardTransaction,
              saleId: existingSale.idSale,
            }
          : null,
      },
      transaction,
    );
  }

  return {
    sale: existingSale,
    ...updatedDetails,
    products: createdProducts,
    entryReceipt: createdEntryReceipt,
    additionalReceipts: createdAdditionalReceipts,
    receivable: createdReceivable,
  };
}

async function getSaleForCancellation(idSale, transaction) {
  return Sales.findOne({
    where: {
      idSale,
    },
    include: [
      {
        model: SaleItems,
        attributes: ["idSaleItem", "productId"],
      },
      {
        model: Receivables,
        attributes: ["idReceivable", "status", "openAmount"],
        required: false,
        include: [
          {
            model: ReceivableInstallments,
            attributes: ["idReceivableInstallment", "status"],
            required: false,
          },
        ],
      },
    ],
    transaction,
    lock: transaction
      ? {
          level: transaction.LOCK.UPDATE,
          of: Sales,
        }
      : undefined,
  });
}

async function getSaleForItemCancellation(idSale, idSaleItem, transaction) {
  return Sales.findOne({
    where: {
      idSale,
    },
    include: [
      {
        model: Customers,
        required: false,
      },
      {
        model: PaymentTypes,
        required: false,
      },
      {
        model: SaleItems,
        required: true,
        include: [
          {
            model: Products,
            include: [
              {
                model: Employees,
                attributes: ["idEmployee", "shortName", "fullName"],
                required: false,
              },
              {
                model: Status,
                attributes: ["id", "desc"],
                required: false,
              },
            ],
            required: false,
          },
        ],
      },
      {
        model: PaymentReceipts,
        required: false,
        include: [
          {
            model: PaymentTypes,
            required: false,
          },
          {
            model: CashEntries,
            required: false,
            attributes: ["idCashEntry", "scope"],
          },
          {
            model: BankEntries,
            required: false,
            attributes: ["idBankEntry", "scope", "accountLabel"],
          },
        ],
      },
      {
        model: Receivables,
        required: false,
        include: [
          {
            model: ReceivableInstallments,
            required: false,
            include: [
              {
                model: PaymentTypes,
                required: false,
              },
            ],
          },
        ],
      },
      {
        model: CardTransactions,
        required: false,
      },
    ],
    order: [
      [SaleItems, "idSaleItem", "ASC"],
      [PaymentReceipts, "paidAt", "ASC"],
      [Receivables, ReceivableInstallments, "installmentNumber", "ASC"],
    ],
    transaction,
    lock: transaction
      ? {
          level: transaction.LOCK.UPDATE,
          of: Sales,
        }
      : undefined,
  }).then((sale) => {
    if (!sale) return null;

    const hasItem = Array.isArray(sale.SaleItems)
      ? sale.SaleItems.some((item) => Number(item.idSaleItem) === Number(idSaleItem))
      : false;

    return hasItem ? sale : null;
  });
}

async function getOrCreateCancelledStatus(transaction) {
  const existingStatus = await Status.findOne({
    where: {
      desc: {
        [Op.iLike]: "cancelada",
      },
    },
    transaction,
  });

  if (existingStatus) {
    return existingStatus;
  }

  return Status.create(
    {
      desc: "cancelada",
    },
    { transaction },
  );
}

async function cancelSale(idSale, transaction) {
  const executor = async (activeTransaction) => {
    const sale = await getSaleForCancellation(idSale, activeTransaction);

    if (!sale) {
      return null;
    }

    await sale.update(
      {
        status: "CANCELLED",
      },
      { transaction: activeTransaction },
    );

    const productIds = Array.isArray(sale.SaleItems)
      ? sale.SaleItems.map((item) => Number(item.productId) || null).filter(Boolean)
      : [];

    if (productIds.length) {
      const cancelledStatus = await getOrCreateCancelledStatus(activeTransaction);

      await Products.update(
        {
          statusId: cancelledStatus.id,
        },
        {
          where: {
            id: productIds,
          },
          transaction: activeTransaction,
        },
      );
    }

    if (sale.Receivable) {
      await sale.Receivable.update(
        {
          status: "CANCELLED",
          openAmount: 0,
        },
        { transaction: activeTransaction },
      );

      if (Array.isArray(sale.Receivable.ReceivableInstallments) && sale.Receivable.ReceivableInstallments.length) {
        await ReceivableInstallments.update(
          {
            status: "CANCELLED",
          },
          {
            where: {
              receivableId: sale.Receivable.idReceivable,
            },
            transaction: activeTransaction,
          },
        );
      }
    }

    return sale;
  };

  if (transaction) {
    return executor(transaction);
  }

  return sequelize.transaction(executor);
}

async function updateSaleItem(idSaleItem, values, transaction) {
  return SaleItems.update(values, {
    where: {
      idSaleItem,
    },
    transaction,
  });
}

async function updateSaleSummary(idSale, values, transaction) {
  return Sales.update(values, {
    where: {
      idSale,
    },
    transaction,
  });
}

async function updateReceivable(idReceivable, values, transaction) {
  return Receivables.update(values, {
    where: {
      idReceivable,
    },
    transaction,
  });
}

async function updateReceivableInstallment(idReceivableInstallment, values, transaction) {
  return ReceivableInstallments.update(values, {
    where: {
      idReceivableInstallment,
    },
    transaction,
  });
}

async function updateProductStatusByIds(productIds, statusId, transaction) {
  if (!Array.isArray(productIds) || !productIds.length) {
    return [0];
  }

  return Products.update(
    {
      statusId,
    },
    {
      where: {
        id: productIds,
      },
      transaction,
    },
  );
}

async function deleteReceivableInstallments(receivableId, where = {}, transaction) {
  return ReceivableInstallments.destroy({
    where: {
      receivableId,
      ...where,
    },
    transaction,
  });
}

async function deleteReceivableInstallmentsByIds(ids, transaction) {
  if (!Array.isArray(ids) || !ids.length) {
    return 0;
  }

  return ReceivableInstallments.destroy({
    where: {
      idReceivableInstallment: ids,
    },
    transaction,
  });
}

async function createReceivableInstallments(installments, transaction) {
  if (!Array.isArray(installments) || !installments.length) {
    return [];
  }

  return ReceivableInstallments.bulkCreate(installments, { transaction });
}

async function updateCardTransactionByReceivableId(receivableId, values, transaction) {
  return CardTransactions.update(values, {
    where: {
      receivableId,
    },
    transaction,
  });
}

async function getSaleById(idSale, transaction) {
  const legacyCompletedSignal = buildLegacyCompletedSignal();
  const include = [
    {
      model: Customers,
    },
    {
      model: Users,
    },
    {
      model: PaymentTypes,
    },
    {
      model: SaleItems,
      include: [
        {
          model: Products,
          include: [
            {
              model: Employees,
              attributes: ["idEmployee", "shortName", "fullName"],
            },
            {
              model: Status,
              attributes: ["id", "desc"],
            },
          ],
        },
      ],
    },
    {
      model: PaymentReceipts,
      include: [
        {
          model: PaymentTypes,
        },
        {
          model: CashEntries,
          required: false,
          attributes: ["idCashEntry", "scope"],
        },
        {
          model: BankEntries,
          required: false,
          attributes: ["idBankEntry", "scope", "accountLabel"],
        },
      ],
    },
    {
      model: Receivables,
      include: [
        {
          model: Suppliers,
          attributes: ["idSupplier", "fullName", "tradeName"],
          required: false,
        },
        {
          model: ReceivableInstallments,
          include: [
            {
              model: PaymentTypes,
            },
          ],
        },
        {
          model: CardTransactions,
        },
      ],
    },
    {
      model: CardTransactions,
    },
    {
      model: CustomerMeasurementValues,
      include: [
        {
          model: MeasurementDefinitions,
          attributes: ["idMeasurementDefinition", "key", "label", "active", "sortOrder"],
          required: false,
        },
      ],
    },
  ];

  if (await hasSaleBudgetPaymentDraftsTable()) {
    include.splice(4, 0, buildSaleBudgetPaymentDraftInclude());
  }

  return Sales.findOne({
    transaction,
    where: {
      idSale,
    },
    attributes: {
      include: [[legacyCompletedSignal, "isLegacyCompleted"]],
    },
    include,
    order: [
      [SaleItems, "idSaleItem", "ASC"],
      [PaymentReceipts, "paidAt", "ASC"],
      [Receivables, ReceivableInstallments, "installmentNumber", "ASC"],
      [CustomerMeasurementValues, "idCustomerMeasurementValue", "ASC"],
    ],
  });
}

async function getCustomerById(customerId) {
  return Customers.findByPk(customerId);
}

async function listSales({
  page = 1,
  pageSize = 10,
  status,
  search,
  customerId,
  customerName,
  paymentTypeId,
  startDate,
  endDate,
} = {}) {
  const where = buildStatusWhere(status);
  const legacyCompletedSignal = buildLegacyCompletedSignal();
  const searchFilters = [];
  const customerWhere = {};
  const paymentTypeWhere = {};
  const paymentReceiptWhere = {};
  const saleItemsWhere = {};

  if (customerId && Number(customerId) > 0) {
    where.customerId = Number(customerId);
  }

  if (customerName) {
    customerWhere[Op.or] = [
      { fullName: { [Op.iLike]: `%${customerName}%` } },
      { companyName: { [Op.iLike]: `%${customerName}%` } },
    ];
  }

  if (startDate || endDate) {
    where.createdAt = {};

    if (startDate) {
      where.createdAt[Op.gte] = new Date(`${startDate}T00:00:00`);
    }

    if (endDate) {
      where.createdAt[Op.lte] = new Date(`${endDate}T23:59:59.999`);
    }
  }

  if (search) {
    const normalizedSearch = String(search).trim();
    const numericSearch = Number(normalizedSearch);

    customerWhere[Op.or] = [
      ...(Array.isArray(customerWhere[Op.or]) ? customerWhere[Op.or] : []),
      { fullName: { [Op.iLike]: `%${normalizedSearch}%` } },
      { companyName: { [Op.iLike]: `%${normalizedSearch}%` } },
    ];
    paymentTypeWhere.desc = { [Op.iLike]: `%${normalizedSearch}%` };
    paymentReceiptWhere.paymentTypeId = { [Op.not]: null };
    saleItemsWhere.description = { [Op.iLike]: `%${normalizedSearch}%` };

    if (Number.isInteger(numericSearch) && numericSearch > 0) {
      searchFilters.push({ idSale: numericSearch });
    }
  }

  if (paymentTypeId && Number(paymentTypeId) > 0) {
    where.paymentTypeId = Number(paymentTypeId);
    paymentReceiptWhere.paymentTypeId = Number(paymentTypeId);
  }

  if (searchFilters.length > 0) {
    where[Op.and] = [...(Array.isArray(where[Op.and]) ? where[Op.and] : []), ...searchFilters];
  }

  const queryOptions = {
    where,
    attributes: {
      include: [[legacyCompletedSignal, "isLegacyCompleted"]],
    },
    include: [
      {
        model: Customers,
        attributes: ["idCustomer", "fullName", "companyName"],
        where: hasConditions(customerWhere) ? customerWhere : undefined,
        required: hasConditions(customerWhere),
      },
      {
        model: PaymentTypes,
        attributes: ["idPaymentType", "desc"],
        where: hasConditions(paymentTypeWhere) ? paymentTypeWhere : undefined,
        required: false,
      },
      {
        model: PaymentReceipts,
        attributes: ["idPaymentReceipt", "paymentTypeId", "receiptType", "amount"],
        required: false,
        where: hasConditions(paymentReceiptWhere) ? paymentReceiptWhere : undefined,
        include: [
          {
            model: PaymentTypes,
            attributes: ["idPaymentType", "desc"],
            required: false,
          },
        ],
      },
      {
        model: Receivables,
        attributes: ["idReceivable", "originalAmount", "openAmount", "status"],
        required: false,
      },
      {
        model: SaleItems,
        attributes: ["idSaleItem", "description", "itemType", "subtotal"],
        where: hasConditions(saleItemsWhere) ? saleItemsWhere : undefined,
        required: false,
      },
    ],
    order: [["idSale", "DESC"], ["createdAt", "DESC"]],
    limit: pageSize,
    offset: (page - 1) * pageSize,
    distinct: true,
  };

  const hasAssociatedFilters = [
    customerWhere,
    paymentTypeWhere,
    paymentReceiptWhere,
    saleItemsWhere,
  ].some(hasConditions);

  const totalAmountPromise = hasAssociatedFilters
    ? Sales.findAll({
        ...queryOptions,
        attributes: ["idSale", "finalAmount"],
        order: undefined,
        limit: undefined,
        offset: undefined,
      })
    : Sales.sum("finalAmount", { where });

  const [result, totalAmountResult] = await Promise.all([
    Sales.findAndCountAll(queryOptions),
    totalAmountPromise,
  ]);

  const totalAmount = Array.isArray(totalAmountResult)
    ? totalAmountResult.reduce(
        (sum, sale) => sum + Number(sale.finalAmount || 0),
        0,
      )
    : Number(totalAmountResult || 0);

  return {
    ...result,
    totalAmount,
  };
}

async function listMeasurementDefinitions() {
  return MeasurementDefinitions.findAll({
    where: {
      active: true,
    },
    attributes: ["idMeasurementDefinition", "key", "label", "sortOrder"],
    order: [["sortOrder", "ASC"], ["label", "ASC"]],
  });
}

module.exports = {
  lockSaleFinancials: receivablesRepository.lockSaleFinancials,
  createSale,
  cancelSale,
  deleteQuote,
  finalizeSale,
  getCustomerById,
  getSaleById,
  getSaleForCancellation,
  getSaleForItemCancellation,
  getSaleForFinalization,
  getOrCreateCancelledStatus,
  listSales,
  listMeasurementDefinitions,
  updateReceivable,
  updateReceivableInstallment,
  updateProductStatusByIds,
  updateCardTransactionByReceivableId,
  createReceivableInstallments,
  deleteReceivableInstallments,
  deleteReceivableInstallmentsByIds,
  updateSaleItem,
  updateSaleSummary,
  updateCompletedSaleStructure,
  updateSaleCustomer,
  updateQuote,
};
