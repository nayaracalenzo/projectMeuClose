const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const vm = require("node:vm");
const test = require("node:test");
const { Sequelize, DataTypes } = require("sequelize");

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

test("validates batch input before starting a transaction", async () => {
  const service = load("../src/services/productsService.js", { "../repositories/productsRepository": {} });
  for (const productIds of [undefined, [], [1, 1], ["1"], [0], [2147483648], Array.from({ length: 11 }, (_, i) => i + 1)]) {
    await assert.rejects(service.updateProductionStatus({ productIds, statusId: 2 }), { statusCode: 400 });
  }
  await assert.rejects(service.updateProductionStatus({ productIds: [1], statusId: null }), { statusCode: 400 });
});

test("PostgreSQL validates and applies the complete production batch", {
  skip: process.env.RUN_DB_TESTS !== "1",
  timeout: 30000,
}, async () => {
  const env = require("dotenv").parse(fs.readFileSync(path.resolve(__dirname, "../.env")));
  const url = new URL(env.DATABASE_URL);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname), "Requires local PostgreSQL");
  const schema = `bulk_production_test_${process.pid}_${Date.now()}`;
  const sequelize = new Sequelize(env.DATABASE_URL, { logging: false, define: { schema } });
  const Status = sequelize.define("Status", { desc: DataTypes.STRING });
  const Sales = sequelize.define("Sales", {
    idSale: { type: DataTypes.INTEGER, primaryKey: true }, status: DataTypes.STRING,
  });
  const Products = sequelize.define("Products", { dsbl: DataTypes.BOOLEAN, description: DataTypes.STRING });
  const SaleItems = sequelize.define("SaleItems", {
    idSaleItem: { type: DataTypes.INTEGER, primaryKey: true },
    itemType: DataTypes.STRING, metadata: DataTypes.JSONB,
  });
  Products.belongsTo(Status, { foreignKey: "statusId" });
  Products.hasMany(SaleItems, { foreignKey: "productId" });
  SaleItems.belongsTo(Sales, { foreignKey: "saleId" });

  const repository = load("../src/repositories/productsRepository.js", {
    "../models": { sequelize, Sequelize, Products, Status, SaleItems, Sales },
  });
  const service = load("../src/services/productsService.js", { "../repositories/productsRepository": repository });

  let createdSchema = false;
  try {
    await sequelize.createSchema(schema);
    createdSchema = true;
    await sequelize.sync();
    await Status.bulkCreate([
      { id: 1, desc: "A produzir" }, { id: 2, desc: "Produzida" }, { id: 3, desc: " CANCELADA " },
    ]);
    await Sales.bulkCreate([
      { idSale: 1, status: "COMPLETED" }, { idSale: 2, status: "CANCELLED" }, { idSale: 3, status: "BUDGET" },
    ]);
    await Products.bulkCreate(Array.from({ length: 9 }, (_, i) => ({
      id: i + 1, statusId: i === 2 ? 2 : i === 3 ? 3 : 1, dsbl: i === 4, description: "Peça",
    })));
    await SaleItems.bulkCreate(Array.from({ length: 9 }, (_, i) => ({
      idSaleItem: i + 1,
      productId: i + 1,
      saleId: i === 5 ? 2 : i === 7 ? 3 : 1,
      itemType: i === 6 ? "READY_MADE" : "CUSTOM_MADE",
      metadata: i === 8 ? { cancellation: { cancelledAt: "2026-12-04" } } : null,
    })));
    const statusOf = async (id) => (await Products.findByPk(id)).statusId;

    for (const id of [4, 5, 6, 7, 8, 9, 999]) {
      await assert.rejects(service.updateProductionStatus({ productIds: [1, id], statusId: 2 }), { statusCode: 400 });
      assert.equal(await statusOf(1), 1);
    }
    for (const statusId of [3, 999]) {
      await assert.rejects(service.updateProductionStatus({ productIds: [1, 2], statusId }), { statusCode: 400 });
      assert.equal(await statusOf(1), 1);
    }

    const update = repository.updateProductionProductsStatus;
    repository.updateProductionProductsStatus = async (...args) => {
      await update(...args);
      throw new Error("Falha de teste após atualizar");
    };
    await assert.rejects(service.updateProductionStatus({ productIds: [1, 2], statusId: 2 }), /Falha de teste/);
    assert.equal(await statusOf(1), 1);
    assert.equal(await statusOf(2), 1);
    repository.updateProductionProductsStatus = update;

    assert.equal((await service.updateProductionStatus({ productIds: [1, 2, 3], statusId: 2 })).updatedCount, 2);
    assert.equal((await service.updateProductionStatus({ productIds: [1, 2], statusId: 2 })).updatedCount, 0);
    assert.equal((await Products.findByPk(1)).description, "Peça");
    assert.equal((await Sales.findByPk(1)).status, "COMPLETED");
  } finally {
    if (createdSchema) await sequelize.dropSchema(schema, { cascade: true });
    await sequelize.close();
  }
});
