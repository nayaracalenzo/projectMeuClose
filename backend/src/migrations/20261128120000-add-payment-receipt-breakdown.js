module.exports = {
  async up(queryInterface, Sequelize) {
    const columns = await queryInterface.describeTable("payment_receipts");
    if (!columns.paymentBreakdown) {
      await queryInterface.addColumn("payment_receipts", "paymentBreakdown", {
        type: Sequelize.JSONB,
        allowNull: true,
      });
    }
  },

  async down(queryInterface) {
    const columns = await queryInterface.describeTable("payment_receipts");
    if (columns.paymentBreakdown) {
      await queryInterface.removeColumn("payment_receipts", "paymentBreakdown");
    }
  },
};
