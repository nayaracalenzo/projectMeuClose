const { sequelize, Products, PurchasePendings } = require("../models");

function getCurrentMonthRange() {
  const now = new Date();
  const startDate = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
  const endDate = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);

  return {
    startDate,
    endDate,
  };
}

async function getPendingProductionCount() {
  const [rows] = await sequelize.query(
    `
      SELECT
        COALESCE(
          SUM(
            CASE
              WHEN si."idSaleItem" IS NOT NULL THEN COALESCE(NULLIF(si."quantity", 0), 1)
              ELSE 1
            END
          ),
          0
        )::int AS "total"
      FROM "products" p
      LEFT JOIN "sale_items" si
        ON si."productId" = p."id"
      WHERE
        COALESCE(p."dsbl", false) = false
        AND p."statusId" IN (1, 5);
    `,
  );

  return Number(rows?.[0]?.total || 0);
}

async function listUpcomingFittings(limit = 8) {
  const normalizedLimit = Math.max(1, Math.min(20, Number(limit) || 8));

  const [rows] = await sequelize.query(
    `
      SELECT
        COALESCE(c."fullName", c."companyName", 'Sem cliente') AS "customer",
        DATE(p."testDate") AS "testDate",
        CAST(
          SUM(
            CASE
              WHEN si."idSaleItem" IS NOT NULL THEN COALESCE(NULLIF(si."quantity", 0), 1)
              ELSE 1
            END
          ) AS INTEGER
        ) AS "piecesCount"
      FROM "products" p
      LEFT JOIN "sale_items" si
        ON si."productId" = p."id"
      LEFT JOIN "customers" c
        ON c."idCustomer" = p."customerId"
      WHERE
        COALESCE(p."dsbl", false) = false
        AND p."statusId" IN (1, 5)
        AND EXISTS (
          SELECT 1
          FROM "sale_items" AS si_type
          WHERE si_type."productId" = p."id"
            AND si_type."itemType" IN ('READY_MADE', 'CUSTOM_MADE')
        )
        AND NOT EXISTS (
          SELECT 1
          FROM "sale_items" AS si2
          INNER JOIN "sales" AS s2
            ON s2."idSale" = si2."saleId"
          WHERE si2."productId" = p."id"
            AND s2."status" = 'BUDGET'
        )
        AND
        p."testDate" IS NOT NULL
        AND DATE(p."testDate") >= CURRENT_DATE
      GROUP BY
        COALESCE(c."fullName", c."companyName", 'Sem cliente'),
        DATE(p."testDate")
      ORDER BY
        (DATE(p."testDate") - CURRENT_DATE) ASC,
        DATE(p."testDate") ASC,
        COALESCE(c."fullName", c."companyName", 'Sem cliente') ASC
      LIMIT :limit;
    `,
    {
      replacements: { limit: normalizedLimit },
    },
  );

  return rows;
}

async function summarizeMonthlyReceivables() {
  const { startDate, endDate } = getCurrentMonthRange();
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const [rows] = await sequelize.query(
    `
      SELECT
        COALESCE(SUM(ri."amount" - ri."waivedAmount"), 0) AS "totalAmount",
        COALESCE(SUM(ri."paidAmount" + COALESCE(receipt_extra.amount, 0)), 0) AS "totalReceived",
        COALESCE(
          SUM(
            CASE
              WHEN ri."status" IN ('PAID', 'CANCELLED') THEN 0
              ELSE ri."amount" - ri."paidAmount"
            END
          ),
          0
        ) AS "totalOpen",
        COALESCE(
          SUM(
            CASE
              WHEN ri."status" IN ('PAID', 'CANCELLED') THEN 0
              WHEN ri."dueDate" >= :startDate AND ri."dueDate" <= :endDate THEN ri."amount" - ri."paidAmount"
              WHEN ri."dueDate" < :startDate THEN ri."amount" - ri."paidAmount"
              ELSE 0
            END
          ),
          0
        ) AS "totalCardOpen",
        COALESCE(
          SUM(
            CASE
              WHEN ri."status" IN ('PAID', 'CANCELLED') THEN 0
              WHEN ri."dueDate" < :today THEN ri."amount" - ri."paidAmount"
              ELSE 0
            END
          ),
          0
        ) AS "totalOverdue"
      FROM "receivable_installments" ri
      LEFT JOIN LATERAL (
        SELECT SUM(pr."amount" - (pr."paymentBreakdown"->>'principalAmount')::numeric) AS amount
        FROM "payment_receipts" pr
        WHERE pr."receivableInstallmentId" = ri."idReceivableInstallment"
          AND pr."paymentBreakdown" IS NOT NULL
      ) receipt_extra ON TRUE
      INNER JOIN "receivables" r
        ON r."idReceivable" = ri."receivableId"
      LEFT JOIN "sales" s ON s."idSale" = r."saleId"
      WHERE
        ri."dueDate" <= :endDate
        AND (ri."status" != 'CANCELLED' OR ri."deletionAuditId" IS NOT NULL)
        AND (r."status" != 'CANCELLED' OR ri."deletionAuditId" IS NOT NULL)
        AND (s."idSale" IS NULL OR s."status" != 'CANCELLED');
    `,
    {
      replacements: { startDate, endDate, today },
    },
  );

  return {
    totalAmount: Number(rows?.[0]?.totalAmount || 0),
    totalOpen: Number(rows?.[0]?.totalOpen || 0),
    totalReceived: Number(rows?.[0]?.totalReceived || 0),
    totalCardOpen: Number(rows?.[0]?.totalCardOpen || 0),
    totalOverdue: Number(rows?.[0]?.totalOverdue || 0),
    startDate,
    endDate,
  };
}

async function summarizeMonthlyPayables() {
  const { startDate, endDate } = getCurrentMonthRange();
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const [rows] = await sequelize.query(
    `
      SELECT
        COALESCE(SUM(p."amount"), 0) AS "totalAmount",
        COALESCE(SUM(p."openAmount"), 0) AS "totalOpen",
        COALESCE(
          SUM(
            CASE
              WHEN p."status" = 'PAID' THEN 0
              WHEN p."dueDate" >= :startDate AND p."dueDate" <= :endDate THEN p."openAmount"
              WHEN p."dueDate" < :startDate THEN p."openAmount"
              ELSE 0
            END
          ),
          0
        ) AS "totalCardOpen",
        COALESCE(
          SUM(
            CASE
              WHEN p."status" = 'PAID' THEN 0
              WHEN p."dueDate" < :today THEN p."openAmount"
              ELSE 0
            END
          ),
          0
        ) AS "totalOverdue"
      FROM "payables" p
      WHERE
        p."status" IN ('OPEN', 'PARTIAL', 'PAID', 'OVERDUE');
    `,
    {
      replacements: { startDate, endDate, today },
    },
  );

  const totalAmount = Number(rows?.[0]?.totalAmount || 0);
  const totalOpen = Number(rows?.[0]?.totalOpen || 0);

  return {
    totalAmount,
    totalOpen,
    totalPaid: Number((totalAmount - totalOpen).toFixed(2)),
    totalCardOpen: Number(rows?.[0]?.totalCardOpen || 0),
    totalOverdue: Number(rows?.[0]?.totalOverdue || 0),
    startDate,
    endDate,
  };
}

async function listPurchasePendings() {
  return PurchasePendings.findAll({
    order: [
      ["done", "ASC"],
      ["createdAt", "DESC"],
    ],
  });
}

async function createPurchasePending(payload) {
  return PurchasePendings.create(payload);
}

async function updatePurchasePending(id, payload) {
  const record = await PurchasePendings.findByPk(id);
  if (!record) return undefined;

  await record.update(payload);
  return record;
}

async function deletePurchasePending(id) {
  const record = await PurchasePendings.findByPk(id);
  if (!record) return undefined;

  await record.destroy();
  return true;
}

module.exports = {
  getPendingProductionCount,
  listUpcomingFittings,
  summarizeMonthlyReceivables,
  summarizeMonthlyPayables,
  listPurchasePendings,
  createPurchasePending,
  updatePurchasePending,
  deletePurchasePending,
};
