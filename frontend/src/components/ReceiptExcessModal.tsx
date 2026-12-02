import { useState, type FormEvent } from "react";
import { Button } from "./Button";
import CustomerModal from "./CustomerModal";
import { formatCurrency } from "../utils/currency";

export type ReceiptExcessChoice = {
  excessDisposition: "CHANGE" | "ADDITIONAL";
  additionalReason?: string;
};

export type ReceiptBreakdown = {
  deliveredAmount: number;
  principalAmount: number;
  interestAmount: number;
  changeAmount: number;
  additionalAmount: number;
  additionalReason: string | null;
};

export function ReceiptBreakdownDetails({ breakdown }: { breakdown: ReceiptBreakdown }) {
  return (
    <div className="space-y-1 text-xs text-neutral-700">
      <p>Valor entregue: {formatCurrency(breakdown.deliveredAmount)}</p>
      {breakdown.interestAmount > 0 && <p>Juros: {formatCurrency(breakdown.interestAmount)}</p>}
      {breakdown.changeAmount > 0 && <p>Troco devolvido: {formatCurrency(breakdown.changeAmount)}</p>}
      {breakdown.additionalAmount > 0 && (
        <>
          <p>Valor adicional: {formatCurrency(breakdown.additionalAmount)}</p>
          <p className="whitespace-pre-wrap break-words">Motivo: {breakdown.additionalReason}</p>
        </>
      )}
    </div>
  );
}

type Props = {
  due: number;
  delivered: number;
  destination: string;
  busy: boolean;
  onClose: () => void;
  onConfirm: (choice: ReceiptExcessChoice) => void;
};

export default function ReceiptExcessModal({ due, delivered, destination, busy, onClose, onConfirm }: Props) {
  const [disposition, setDisposition] = useState<ReceiptExcessChoice["excessDisposition"]>("CHANGE");
  const [reason, setReason] = useState("");
  const excess = Number((delivered - due).toFixed(2));
  const asAdditional = disposition === "ADDITIONAL";
  const canConfirm = !busy && excess > 0 && (!asAdditional || reason.trim().length > 0);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canConfirm) return;
    onConfirm({
      excessDisposition: disposition,
      ...(asAdditional ? { additionalReason: reason.trim() } : {}),
    });
  }

  return (
    <CustomerModal open title="Confirmar recebimento" size="sm" onClose={busy ? () => {} : onClose}>
      <form className="space-y-4 text-sm text-primary" onSubmit={submit}>
        <dl className="space-y-3 border-b border-outline-variant/35 pb-4">
          <div className="flex justify-between gap-4"><dt>Valor devido</dt><dd className="font-semibold">{formatCurrency(due)}</dd></div>
          <div className="flex justify-between gap-4"><dt>Valor entregue pela cliente</dt><dd className="font-semibold">{formatCurrency(delivered)}</dd></div>
        </dl>
        <fieldset disabled={busy} className="space-y-3">
          <legend className="mb-3 font-semibold">Como deseja registrar os {formatCurrency(excess)} excedentes?</legend>
          <label className="flex items-center gap-2">
            <input type="radio" name="receipt-excess" checked={!asAdditional} onChange={() => setDisposition("CHANGE")} className="accent-primary" />
            Devolver como troco
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="receipt-excess" checked={asAdditional} onChange={() => setDisposition("ADDITIONAL")} className="accent-primary" />
            Registrar como valor adicional
          </label>
          {asAdditional && (
            <label className="block font-semibold">
              Motivo do adicional
              <textarea
                required maxLength={500} rows={3} value={reason}
                onChange={(event) => setReason(event.target.value)}
                className="mt-1 block w-full rounded border border-outline-variant/60 p-2 font-normal"
              />
            </label>
          )}
        </fieldset>
        <dl className="space-y-3 rounded-lg bg-surface-low p-4">
          <div className="flex justify-between gap-4"><dt>Valor registrado {destination}</dt><dd className="font-semibold">{formatCurrency(asAdditional ? delivered : due)}</dd></div>
          <div className="flex justify-between gap-4"><dt>Troco a devolver</dt><dd className="font-semibold">{formatCurrency(asAdditional ? 0 : excess)}</dd></div>
          <div className="flex justify-between gap-4"><dt>Valor adicional</dt><dd className="font-semibold">{formatCurrency(asAdditional ? excess : 0)}</dd></div>
        </dl>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>Voltar</Button>
          <Button type="submit" variant="primary" disabled={!canConfirm}>Confirmar recebimento</Button>
        </div>
      </form>
    </CustomerModal>
  );
}
