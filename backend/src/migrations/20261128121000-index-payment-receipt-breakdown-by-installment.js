const indexName = "payment_receipts_breakdown_installment_idx";

module.exports = {
  async up(queryInterface, Sequelize) {
    const indexes = await queryInterface.showIndex("payment_receipts");
    if (!indexes.some((index) => index.name === indexName)) {
      await queryInterface.addIndex("payment_receipts", ["receivableInstallmentId"], {
        name: indexName,
        where: { paymentBreakdown: { [Sequelize.Op.ne]: null } },
      });
    }
  },

  async down(queryInterface) {
    const indexes = await queryInterface.showIndex("payment_receipts");
    if (indexes.some((index) => index.name === indexName)) {
      await queryInterface.removeIndex("payment_receipts", indexName);
    }
  },
};
