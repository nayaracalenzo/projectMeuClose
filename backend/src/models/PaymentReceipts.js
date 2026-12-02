const PaymentReceiptsSchema = (sequelize, DataTypes) => {
  const PaymentReceipts = sequelize.define(
    "PaymentReceipts",
    {
      idPaymentReceipt: {
        type: DataTypes.INTEGER,
        primaryKey: true,
        autoIncrement: true,
        allowNull: false,
      },
      saleId: {
        type: DataTypes.INTEGER,
        allowNull: true,
      },
      receivableInstallmentId: {
        type: DataTypes.INTEGER,
        allowNull: true,
      },
      paymentTypeId: {
        type: DataTypes.INTEGER,
        allowNull: true,
      },
      receiptType: {
        type: DataTypes.ENUM("ENTRY", "SALE_FULL", "INSTALLMENT", "CUSTOMER_CREDIT"),
        allowNull: false,
      },
      amount: {
        type: DataTypes.DECIMAL(10, 2),
        allowNull: false,
      },
      paymentBreakdown: {
        type: DataTypes.JSONB,
        allowNull: true,
      },
      paidAt: {
        type: DataTypes.DATE,
        allowNull: false,
      },
      referenceCode: {
        type: DataTypes.STRING(100),
        allowNull: true,
      },
    },
    {
      tableName: "payment_receipts",
      timestamps: true,
    }
  );

  PaymentReceipts.associate = (models) => {
    PaymentReceipts.belongsTo(models.Sales, {
      foreignKey: "saleId",
    });
    PaymentReceipts.belongsTo(models.ReceivableInstallments, {
      foreignKey: "receivableInstallmentId",
    });
    PaymentReceipts.belongsTo(models.PaymentTypes, {
      foreignKey: "paymentTypeId",
    });
    PaymentReceipts.hasMany(models.CustomerCreditUsages, {
      foreignKey: "paymentReceiptId",
    });
    PaymentReceipts.hasMany(models.CashEntries, {
      foreignKey: "paymentReceiptId",
    });
    PaymentReceipts.hasMany(models.BankEntries, {
      foreignKey: "paymentReceiptId",
    });
  };

  return PaymentReceipts;
};

module.exports = PaymentReceiptsSchema;
