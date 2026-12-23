import { memo } from "react";
import SearchableSelect from "./SearchableSelect";

export type MeasurementOption = {
  value: string;
  label: string;
};

type MeasurementsFieldsProps = {
  contextKey: string | number;
  fieldClassName: string;
  measurements: Record<string, string>;
  measurementOptions: MeasurementOption[];
  onUpdateMeasurement: (field: string, value: string) => void;
  onCreateMeasurementRequest?: () => void;
  extraMeasurements?: {
    availableOptions: MeasurementOption[];
    removableKeys: ReadonlySet<string>;
    onAdd: (field: string) => void;
    onRemove: (field: string) => void;
  };
  readOnly?: boolean;
};

function MeasurementsFieldsComponent({
  contextKey,
  fieldClassName,
  measurements,
  measurementOptions,
  onUpdateMeasurement,
  onCreateMeasurementRequest,
  extraMeasurements,
  readOnly = false,
}: MeasurementsFieldsProps) {
  const createButton = onCreateMeasurementRequest ? (
    <button
      type="button"
      onClick={onCreateMeasurementRequest}
      className="h-10 min-w-10 shrink-0 rounded border border-outline-variant/60 bg-white px-3 text-lg leading-none text-primary"
      aria-label="Cadastrar nova medida"
      title="Cadastrar nova medida"
    >
      +
    </button>
  ) : null;
  const showMeasurementSearch = !readOnly && Boolean(extraMeasurements);

  return (
    <div className="mt-4 rounded border border-outline-variant/60 bg-white p-3">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-primary">Medidas</p>
          {!extraMeasurements && (
            <p className="text-xs text-neutral-600">
              Todas as medidas aparecem na tela e podem ser ajustadas rapidamente.
            </p>
          )}
        </div>

        {!showMeasurementSearch && createButton}
      </div>

      {showMeasurementSearch && extraMeasurements && (
        <div className="mb-3 max-w-sm">
          <label
            htmlFor={`add-measurement-${contextKey}`}
            className="mb-1 block text-xs text-primary"
          >
            Adicionar medida
          </label>
          <div className="flex items-center gap-2">
            <SearchableSelect
              id={`add-measurement-${contextKey}`}
              value=""
              clearOnSelect
              options={extraMeasurements.availableOptions}
              onChange={extraMeasurements.onAdd}
              placeholder="Digite para buscar uma medida"
              className="relative min-w-0 flex-1"
              inputClassName={fieldClassName}
              dropdownClassName="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border border-outline-variant/60 bg-white shadow-lg"
              optionClassName="block w-full border-b border-outline-variant/30 px-3 py-2 text-left text-sm last:border-0 hover:bg-surface-low"
              emptyMessage="Nenhuma medida encontrada. Use + para cadastrar uma nova medida."
              promptMessage="Nenhuma medida extra disponível. Use + para cadastrar uma nova medida."
            />
            {createButton}
          </div>
        </div>
      )}

      <div
        className={`grid grid-cols-2 gap-2 md:grid-cols-4 ${extraMeasurements ? "lg:grid-cols-5" : "xl:grid-cols-8"}`}
      >
        {measurementOptions.map((item) => (
          <div key={`${contextKey}-${item.value}`} className="min-w-0">
            <div className={extraMeasurements ? "mb-1 flex min-h-6 items-center gap-1" : "mb-1"}>
              <label
                htmlFor={`measurement-${contextKey}-${item.value}`}
                className="block min-w-0 max-w-full flex-1 truncate text-xs leading-tight text-primary"
                title={`${item.label} (cm)`}
              >
                {item.label} (cm)
              </label>
              {!readOnly && extraMeasurements?.removableKeys.has(item.value) && (
                <button
                  type="button"
                  className="h-6 w-6 shrink-0 rounded text-primary hover:bg-surface-low"
                  onClick={() => extraMeasurements.onRemove(item.value)}
                  aria-label={`Remover medida ${item.label}`}
                  title={`Remover medida ${item.label}`}
                >
                  ×
                </button>
              )}
            </div>
            <input
              id={`measurement-${contextKey}-${item.value}`}
              value={String(measurements[item.value] || "")}
              onChange={(event) => onUpdateMeasurement(item.value, event.target.value)}
              className={`${fieldClassName} h-8 px-2 text-xs`}
              inputMode="decimal"
              readOnly={readOnly}
            />
          </div>
        ))}
      </div>

    </div>
  );
}

const MeasurementsFields = memo(MeasurementsFieldsComponent);

export default MeasurementsFields;
