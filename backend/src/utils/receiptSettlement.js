const { validationError } = require("../errors/AppError");
const { normalizeShortOrIsoDateToIso } = require("./normalizeDate");

const MAX_REASON_LENGTH = 500;
const MS_PER_DAY = 86400000;
const cents = (amount) => Math.round((Number(amount) + Number.EPSILON) * 100);

function calendarDay(value) {
  const iso = value instanceof Date ? value.toISOString().slice(0, 10) : normalizeShortOrIsoDateToIso(value);
  return iso ? Date.parse(iso) / MS_PER_DAY : null;
}

function installmentDue(principal, baseDate, paymentDate, discardInterest) {
  const baseDay = calendarDay(baseDate);
  const paidDay = calendarDay(paymentDate);
  const overdueDays = baseDay === null || paidDay === null ? 0 : Math.max(0, paidDay - baseDay);
  const interestCents = discardInterest ? 0 : Math.round(cents(principal) * overdueDays / 500);
  return (cents(principal) + interestCents) / 100;
}

function settleReceipt({ amount, principal, due, expectedAmountDue, excessDisposition, additionalReason, allowZeroDue = false }) {
  const deliveredCents = cents(amount);
  const dueCents = cents(due);
  if (!Number.isSafeInteger(deliveredCents) || deliveredCents <= 0 || deliveredCents > 9999999999) {
    throw validationError("Informe um valor recebido válido.");
  }
  if (dueCents < 0 || (dueCents === 0 && !allowZeroDue)) {
    throw validationError("Esta conta já está quitada.");
  }
  if (expectedAmountDue !== undefined && cents(expectedAmountDue) !== dueCents) {
    throw validationError("O valor devido mudou. Reabra o recebimento e confira o saldo.");
  }

  const excessCents = Math.max(0, deliveredCents - dueCents);
  if (excessCents > 0 && !["CHANGE", "ADDITIONAL"].includes(excessDisposition)) {
    throw validationError("Escolha como registrar o valor excedente.");
  }
  if (excessCents === 0 && (excessDisposition != null || additionalReason != null)) {
    throw validationError("O valor informado não tem excedente.");
  }
  const reason = typeof additionalReason === "string" ? additionalReason.trim() : "";
  const asAdditional = excessDisposition === "ADDITIONAL";
  if (asAdditional && (!reason || reason.length > MAX_REASON_LENGTH)) {
    throw validationError("Informe o motivo do adicional com até 500 caracteres.");
  }

  const principalCents = Math.min(cents(principal), deliveredCents);
  const changeCents = asAdditional ? 0 : excessCents;
  return {
    amount: (deliveredCents - changeCents) / 100,
    breakdown: {
      deliveredAmount: deliveredCents / 100,
      principalAmount: principalCents / 100,
      interestAmount: (Math.min(deliveredCents, dueCents) - principalCents) / 100,
      changeAmount: changeCents / 100,
      additionalAmount: (asAdditional ? excessCents : 0) / 100,
      additionalReason: asAdditional ? reason : null,
    },
  };
}

const sumAdditionalAmounts = (receipts = []) =>
  receipts.reduce((sum, receipt) => sum + cents(receipt.paymentBreakdown?.additionalAmount || 0), 0) / 100;

module.exports = { installmentDue, settleReceipt, sumAdditionalAmounts };
