import { useCallback, useEffect, useMemo, useState } from "react";
import { ImagePlus, Trash2 } from "lucide-react";
import { getUserFacingApiErrorMessage } from "../utils/apiError";
import { formatCurrencyInput, parseCurrencyToNumber } from "../utils/currency";
import {
  formatLegacyShortDateInput,
} from "../utils/legacyDate";
import {
  getRequest,
  postRequest,
  uploadReferenceImageRequest,
  type UploadedReferenceImage,
} from "../services/request";
import MeasurementsFields from "./MeasurementsFields";
import CustomerModal from "./CustomerModal";
import DatePickerInput from "./DatePickerInput";
import NoticeToast from "./NoticeToast";
import SearchableSelect from "./SearchableSelect";
import ReferenceImagePreview from "./ReferenceImagePreview";

interface AdminOption {
  desc?: string | null;
}

type QuickCreateResource =
  | "clothings-types"
  | "fabrics"
  | "colors"
  | "measurement-definitions";

type QuickCreateNotice = {
  tone: "success" | "error";
  title?: string;
  message: string;
};

interface SeamstressOption {
  id: number;
  shortName: string;
}

export type MeasurementOption = {
  idMeasurementDefinition: number;
  value: string;
  label: string;
};

export type CustomMadeMeasurements = Record<string, string>;

export type MeasurementField = string;

const fallbackMeasurementOptions = [
  { value: "busto", label: "Busto" },
  { value: "alturaBusto", label: "Altura do busto" },
  { value: "braco", label: "Braço" },
  { value: "cintura", label: "Cintura" },
  { value: "cinturaBaixa", label: "Abaixo da cintura" },
  { value: "cos", label: "Cos" },
  { value: "quadril", label: "Quadril" },
  { value: "costas", label: "Costas" },
  { value: "colete", label: "Colete" },
  { value: "gancho", label: "Gancho" },
  { value: "comprimentoSaia", label: "Comprimento saia" },
  { value: "comprimentoBlusa", label: "Comprimento blusa" },
  { value: "comprimentoCalca", label: "Comprimento calça" },
  { value: "comprimentoManga", label: "Comprimento manga" },
  { value: "comprimentoVestido", label: "Comprimento vestido" },
  { value: "comprimentoBermuda", label: "Comprimento bermuda" },
  { value: "perna", label: "Perna" },
  { value: "coice", label: "Coice" },
];

const DEFAULT_MEASUREMENT_COUNT = 10;

interface CustomMadeProduct {
  id: number;
  type: string;
  fabric: string;
  color: string;
  measurements: CustomMadeMeasurements;
  selectedMeasurements: MeasurementField[];
  description: string;
  price: string;
  discountPercent: string;
  details: string;
  status: string;
  seamstress: string;
  fittingDate: string;
  seamstressCost: string;
  referenceImages: UploadedReferenceImage[];
}

export interface CustomMadeProductDraft {
  id: number;
  productMode?: string | null;
  type: string;
  fabric: string;
  color: string;
  measurements: CustomMadeMeasurements;
  selectedMeasurements: MeasurementField[];
  description: string;
  price: string;
  discountPercent: string;
  details: string;
  status: string;
  seamstress: string;
  fittingDate: string;
  seamstressCost: string;
  referenceImages?: UploadedReferenceImage[];
}

export interface CustomMadeSummaryItem {
  type: string;
  description: string;
  fittingDate?: string | null;
  quantity: number;
  value: number;
  discountAmount: number;
  finalValue: number;
}

interface CustomMadeClothingProps {
  initialProducts?: CustomMadeProductDraft[];
  customerMeasurements?: CustomMadeMeasurements;
  saleMeasurements?: CustomMadeMeasurements;
  onSummaryChange?: (items: CustomMadeSummaryItem[]) => void;
  onProductsChange?: (items: CustomMadeProductDraft[]) => void;
}

const emptyMeasurements = (): CustomMadeMeasurements => ({});

function normalizeAdminOptions(data: unknown) {
  if (!Array.isArray(data)) return [];

  return data
    .map((item) => String((item as AdminOption)?.desc || "").trim())
    .filter(Boolean)
    .sort((left, right) => left.localeCompare(right, "pt-BR"));
}

function normalizeMeasurementOptions(data: unknown): MeasurementOption[] {
  if (!Array.isArray(data)) return [];

  return data
    .map((item) => {
      const record = item as {
        idMeasurementDefinition?: number;
        key?: string | null;
        label?: string | null;
      };

      const key = String(record.key || "").trim();
      const label = String(record.label || "").trim();
      const idMeasurementDefinition = Number(record.idMeasurementDefinition || 0);

      if (!key || !label || !idMeasurementDefinition) {
        return null;
      }

      return {
        idMeasurementDefinition,
        value: key,
        label,
      };
    })
    .filter((item): item is MeasurementOption => Boolean(item));
}

function buildFallbackMeasurementOptions(): MeasurementOption[] {
  return fallbackMeasurementOptions.map((item, index) => ({
    idMeasurementDefinition: index + 1,
    value: item.value,
    label: item.label,
  }));
}

function buildCustomMadeDescription(product: {
  type: string;
  fabric: string;
  color: string;
}) {
  const parts = [product.type, product.fabric, product.color]
    .map((value) => String(value || "").trim())
    .filter(Boolean);

  return parts.length ? parts.join(" - ") : "Sob medida";
}

export default function CustomMadeClothing({
  initialProducts,
  customerMeasurements,
  saleMeasurements,
  onSummaryChange,
  onProductsChange,
}: CustomMadeClothingProps) {
  const [seamstresses, setSeamstresses] = useState<SeamstressOption[]>([]);
  const [measurementOptions, setMeasurementOptions] = useState<MeasurementOption[]>(
    buildFallbackMeasurementOptions(),
  );
  const [createdMeasurementOptions, setCreatedMeasurementOptions] = useState<
    MeasurementOption[]
  >([]);
  const [selectedExtraKeys, setSelectedExtraKeys] = useState<Set<MeasurementField>>(
    () =>
      new Set(
        initialProducts?.flatMap((product) =>
          product.selectedMeasurements.filter((key) =>
            String(product.measurements[key] ?? "").trim(),
          ),
        ),
      ),
  );
  const [clothingTypes, setClothingTypes] = useState<string[]>([]);
  const [fabrics, setFabrics] = useState<string[]>([]);
  const [colors, setColors] = useState<string[]>([]);
  const [isQuickCreateOpen, setIsQuickCreateOpen] = useState(false);
  const [quickCreateResource, setQuickCreateResource] =
    useState<QuickCreateResource>("clothings-types");
  const [quickCreateProductId, setQuickCreateProductId] = useState<number | null>(null);
  const [quickCreateValue, setQuickCreateValue] = useState("");
  const [quickCreateSubmitting, setQuickCreateSubmitting] = useState(false);
  const [quickCreateError, setQuickCreateError] = useState("");
  const [notice, setNotice] = useState<QuickCreateNotice | null>(null);
  const [uploadingProductIds, setUploadingProductIds] = useState<Set<number>>(
    () => new Set(),
  );
  const [referenceImageErrors, setReferenceImageErrors] = useState<
    Record<number, string>
  >({});
  const [savedMeasurements] = useState<CustomMadeMeasurements>(
    () =>
      initialProducts?.find((product) => Object.keys(product.measurements || {}).length > 0)
        ?.measurements || {},
  );
  const [editedMeasurements, setEditedMeasurements] =
    useState<CustomMadeMeasurements>(emptyMeasurements);
  const sharedMeasurements = useMemo(
    () => ({ ...customerMeasurements, ...saleMeasurements, ...savedMeasurements, ...editedMeasurements }),
    [customerMeasurements, saleMeasurements, savedMeasurements, editedMeasurements],
  );

  const { visibleMeasurements, selectableMeasurements, removableKeys } = useMemo(() => {
    const defaults = measurementOptions.slice(0, DEFAULT_MEASUREMENT_COUNT);
    const catalog = new Map(
      [...measurementOptions, ...createdMeasurementOptions].map((option) => [
        option.value,
        option,
      ]),
    );
    defaults.forEach(({ value }) => catalog.delete(value));

    const extras = Array.from(catalog.values());
    const visibleExtras = extras.filter(({ value }) => selectedExtraKeys.has(value));
    return {
      visibleMeasurements: [...defaults, ...visibleExtras],
      selectableMeasurements: extras.filter(({ value }) => !selectedExtraKeys.has(value)),
      removableKeys: new Set(visibleExtras.map(({ value }) => value)),
    };
  }, [measurementOptions, createdMeasurementOptions, selectedExtraKeys]);

  const addExtraMeasurement = useCallback((field: MeasurementField) => {
    setSelectedExtraKeys((prev) => new Set(prev).add(field));
  }, []);

  const removeExtraMeasurement = useCallback((field: MeasurementField) => {
    setSelectedExtraKeys((prev) => {
      const next = new Set(prev);
      next.delete(field);
      return next;
    });
  }, []);
  const buildEmptyProduct = (id: number): CustomMadeProduct => ({
    id,
    type: "",
    fabric: "",
    color: "",
    measurements: emptyMeasurements(),
    selectedMeasurements: [],
    description: "",
    price: "",
    discountPercent: "",
    details: "",
    status: "A PRODUZIR",
    seamstress: "",
    fittingDate: "",
    seamstressCost: "",
    referenceImages: [],
  });
  const [products, setProducts] = useState<CustomMadeProduct[]>(
    initialProducts?.length
      ? initialProducts.map((product, index) => ({
          ...product,
          id: product.id || index + 1,
          fittingDate: formatLegacyShortDateInput(product.fittingDate),
          measurements: emptyMeasurements(),
          selectedMeasurements: [...product.selectedMeasurements],
          referenceImages: Array.isArray(product.referenceImages)
            ? [...product.referenceImages]
            : [],
        }))
      : [buildEmptyProduct(1)],
  );

  const fieldClassName =
    "h-10 w-full rounded border border-outline-variant/60 bg-white px-3 text-sm text-primary focus:outline-none focus:ring-2 focus:ring-secondary/70";
  const getDiscountPercent = (value: string) => {
    const parsed = Number(value.replace(",", "."));
    if (!Number.isFinite(parsed)) return 0;
    return Math.min(100, Math.max(0, parsed));
  };

  const quickCreateConfig = useMemo(
    () => ({
      "clothings-types": {
        endpoint: "/admin/clothings-types",
        label: "tipo de roupa",
        buttonLabel: "Tipo",
      },
      fabrics: {
        endpoint: "/admin/fabrics",
        label: "tecido",
        buttonLabel: "Tecido",
      },
      colors: {
        endpoint: "/admin/colors",
        label: "cor",
        buttonLabel: "Cor",
      },
      "measurement-definitions": {
        endpoint: "/admin/measurement-definitions",
        label: "medida",
        buttonLabel: "Medida",
      },
    }),
    [],
  );

  const closeQuickCreateModal = useCallback(() => {
    setIsQuickCreateOpen(false);
    setQuickCreateProductId(null);
    setQuickCreateValue("");
    setQuickCreateError("");
    setQuickCreateSubmitting(false);
  }, []);

  const openQuickCreateModal = useCallback((resource: QuickCreateResource, productId: number) => {
    setQuickCreateResource(resource);
    setQuickCreateProductId(productId);
    setQuickCreateValue("");
    setQuickCreateError("");
    setIsQuickCreateOpen(true);
  }, []);

  useEffect(() => {
    const fetchReferenceData = async () => {
      try {
        const [
          employeesData,
          clothingTypesData,
          fabricsData,
          colorsData,
          measurementDefinitionsData,
        ] = await Promise.all([
          getRequest("/admin/employees"),
          getRequest("/admin/clothings-types"),
          getRequest("/admin/fabrics"),
          getRequest("/admin/colors"),
          getRequest("/admin/measurement-definitions"),
        ]);

        const parsedSeamstresses = employeesData
          .filter(
            (employee: {
              idEmployee?: number;
              roleId?: number;
              active?: boolean;
              shortName?: string | null;
            }) =>
              Number(employee.roleId) === 3 &&
              employee.active === true &&
              Boolean(employee.shortName),
          )
          .map((employee: { idEmployee?: number; shortName?: string | null }) => ({
            id: Number(employee.idEmployee),
            shortName: String(employee.shortName).trim(),
          }))
          .sort((left: SeamstressOption, right: SeamstressOption) =>
            left.shortName.localeCompare(right.shortName, "pt-BR"),
          );

        setSeamstresses(parsedSeamstresses);
        setClothingTypes(normalizeAdminOptions(clothingTypesData));
        setFabrics(normalizeAdminOptions(fabricsData));
        setColors(normalizeAdminOptions(colorsData));
        setMeasurementOptions(normalizeMeasurementOptions(measurementDefinitionsData));
      } catch (error) {
        console.error("Erro ao buscar dados de referência da roupa sob medida", error);
      }
    };

    fetchReferenceData();
  }, []);

  const updateProduct = (
    productId: number,
    field: keyof Omit<CustomMadeProduct, "id" | "measurements" | "selectedMeasurements">,
    value: string,
  ) => {
    setProducts((prev) =>
      prev.map((product) =>
        product.id === productId ? { ...product, [field]: value } : product,
      ),
    );
  };

  const updateMeasurement = useCallback((field: MeasurementField, value: string) => {
    setEditedMeasurements((prev) => ({
      ...prev,
      [field]: value,
    }));
  }, []);

  const handlePriceChange = (productId: number, value: string) => {
    const formattedPrice = formatCurrencyInput(value);

    setProducts((prev) =>
      prev.map((product) => {
        if (product.id !== productId) return product;

        const nextPriceNumber = parseCurrencyToNumber(formattedPrice);
        const seamstressCostNumber = parseCurrencyToNumber(product.seamstressCost);

        return {
          ...product,
          price: formattedPrice,
          seamstressCost:
            seamstressCostNumber > nextPriceNumber ? formattedPrice : product.seamstressCost,
        };
      }),
    );
  };

  const handleSeamstressCostChange = (productId: number, value: string) => {
    const formattedCost = formatCurrencyInput(value);

    setProducts((prev) =>
      prev.map((product) => {
        if (product.id !== productId) return product;

        const priceNumber = parseCurrencyToNumber(product.price);
        const seamstressCostNumber = parseCurrencyToNumber(formattedCost);

        return {
          ...product,
          seamstressCost: seamstressCostNumber > priceNumber ? product.price : formattedCost,
        };
      }),
    );
  };

  const removeProduct = (productId: number) => {
    setProducts((prev) => prev.filter((product) => product.id !== productId));
  };

  const handleReferenceImagesChange = async (
    productId: number,
    files: FileList | null,
  ) => {
    const selectedFiles = Array.from(files || []);
    if (!selectedFiles.length) return;

    const currentCount =
      products.find((product) => product.id === productId)?.referenceImages.length || 0;
    const availableSlots = Math.max(0, 5 - currentCount);

    if (availableSlots === 0) {
      setReferenceImageErrors((prev) => ({
        ...prev,
        [productId]: "Cada peça pode ter no máximo 5 fotos de referência.",
      }));
      return;
    }

    const filesToUpload = selectedFiles.slice(0, availableSlots);
    const invalidFile = filesToUpload.find(
      (file) =>
        !["image/jpeg", "image/png", "image/webp"].includes(file.type) ||
        file.size > 5 * 1024 * 1024,
    );

    if (invalidFile) {
      setReferenceImageErrors((prev) => ({
        ...prev,
        [productId]: "Use imagens JPG, PNG ou WEBP com até 5 MB cada.",
      }));
      return;
    }

    setUploadingProductIds((prev) => new Set(prev).add(productId));
    setReferenceImageErrors((prev) => ({ ...prev, [productId]: "" }));

    try {
      for (const file of filesToUpload) {
        const uploaded = await uploadReferenceImageRequest(file);
        setProducts((prev) =>
          prev.map((product) =>
            product.id === productId
              ? {
                  ...product,
                  referenceImages: [...product.referenceImages, uploaded].slice(0, 5),
                }
              : product,
          ),
        );
      }

      if (selectedFiles.length > availableSlots) {
        setReferenceImageErrors((prev) => ({
          ...prev,
          [productId]: "Algumas fotos não foram adicionadas porque o limite é de 5 por peça.",
        }));
      }
    } catch (error) {
      setReferenceImageErrors((prev) => ({
        ...prev,
        [productId]: getUserFacingApiErrorMessage(
          error,
          "Não foi possível enviar a foto de referência.",
        ),
      }));
    } finally {
      setUploadingProductIds((prev) => {
        const next = new Set(prev);
        next.delete(productId);
        return next;
      });
    }
  };

  const removeReferenceImage = (productId: number, imageId: number) => {
    setProducts((prev) =>
      prev.map((product) =>
        product.id === productId
          ? {
              ...product,
              referenceImages: product.referenceImages.filter(
                (image) => image.id !== imageId,
              ),
            }
          : product,
      ),
    );
    setReferenceImageErrors((prev) => ({ ...prev, [productId]: "" }));
  };

  const syncQuickCreateOptions = useCallback(
    (resource: QuickCreateResource, nextValue: string) => {
      const appendUniqueSorted = (currentItems: string[]) =>
        Array.from(new Set([...currentItems, nextValue])).sort((left, right) =>
          left.localeCompare(right, "pt-BR"),
        );

      if (resource === "clothings-types") {
        setClothingTypes((prev) => appendUniqueSorted(prev));
        return;
      }

      if (resource === "fabrics") {
        setFabrics((prev) => appendUniqueSorted(prev));
        return;
      }

      setColors((prev) => appendUniqueSorted(prev));
    },
    [],
  );

  const handleQuickCreateSubmit = useCallback(
    async (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();

      const normalizedValue = quickCreateValue.trim();
      if (!normalizedValue) {
        setQuickCreateError("Informe uma descrição para salvar.");
        return;
      }

      try {
        setQuickCreateSubmitting(true);
        setQuickCreateError("");

        const created = await postRequest(
          quickCreateConfig[quickCreateResource].endpoint,
          quickCreateResource === "measurement-definitions"
            ? { label: normalizedValue }
            : { desc: normalizedValue },
        );

        if (quickCreateResource === "measurement-definitions") {
          const createdMeasurement = normalizeMeasurementOptions([created])[0];

          if (createdMeasurement) {
            setCreatedMeasurementOptions((prev) => [...prev, createdMeasurement]);
            addExtraMeasurement(createdMeasurement.value);
          }
        } else {
          syncQuickCreateOptions(quickCreateResource, normalizedValue);
        }

        setProducts((prev) =>
          prev.map((product) => {
            if (product.id !== quickCreateProductId) {
              return product;
            }

            if (quickCreateResource === "clothings-types") {
              return { ...product, type: normalizedValue };
            }

            if (quickCreateResource === "fabrics") {
              return { ...product, fabric: normalizedValue };
            }

            if (quickCreateResource === "measurement-definitions") {
              return product;
            }

            return { ...product, color: normalizedValue };
          }),
        );

        closeQuickCreateModal();
        setNotice({
          tone: "success",
          title: "Cadastro realizado",
          message: `${quickCreateConfig[quickCreateResource].buttonLabel} adicionado com sucesso.`,
        });
      } catch (error: unknown) {
        console.error("Erro ao cadastrar opção administrativa da roupa sob medida", error);
        const message = getUserFacingApiErrorMessage(error, "Não foi possível salvar o cadastro.");
        setQuickCreateError(message);
        setNotice({
          tone: "error",
          title: "Erro ao cadastrar",
          message,
        });
      } finally {
        setQuickCreateSubmitting(false);
      }
    },
    [
      addExtraMeasurement,
      closeQuickCreateModal,
      quickCreateConfig,
      quickCreateProductId,
      quickCreateResource,
      quickCreateValue,
      syncQuickCreateOptions,
    ],
  );

  useEffect(() => {
    if (!onSummaryChange) return;

    onSummaryChange(
      products.map((product) => {
        const value = parseCurrencyToNumber(product.price);
        const discountPercent = getDiscountPercent(product.discountPercent);
        const discountAmount = Number(((value * discountPercent) / 100).toFixed(2));

        return {
          type: product.type || "Sob-medida",
          description: buildCustomMadeDescription(product),
          fittingDate: product.fittingDate || null,
          quantity: 1,
          value,
          discountAmount,
          finalValue: Number((value - discountAmount).toFixed(2)),
        };
      }),
    );
  }, [onSummaryChange, products]);

  useEffect(() => {
    if (!onProductsChange) return;

    const visibleKeys = visibleMeasurements.map((item) => item.value);
    const measurements = Object.fromEntries(
      visibleKeys.map((key) => [key, sharedMeasurements[key] ?? ""]),
    );

    onProductsChange(
      products.map((product) => ({
        ...product,
        measurements,
        selectedMeasurements: visibleKeys,
      })),
    );
  }, [onProductsChange, products, sharedMeasurements, visibleMeasurements]);

  return (
    <div className="bg-white">
      <div className="flex flex-col">
        {products.map((product, index) => (
          <div
            key={product.id}
            className="rounded border border-outline-variant/50 bg-surface-lowest p-4"
          >
            <div className="mb-2 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm font-semibold text-primary">Produto {index + 1}</p>
              {products.length > 1 && (
                <button
                  type="button"
                  onClick={() => removeProduct(product.id)}
                  className="h-8 rounded border border-outline-variant/60 bg-white px-3 text-sm text-primary"
                >
                  Remover
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-[90px_minmax(0,1fr)_42px] md:items-center">
              <label htmlFor={`type-${product.id}`} className="text-sm text-primary">
                Tipo
              </label>
              <SearchableSelect
                id={`type-${product.id}`}
                value={product.type}
                onChange={(nextValue) => updateProduct(product.id, "type", nextValue)}
                options={clothingTypes.map((item) => ({ value: item, label: item }))}
                className="relative"
                inputClassName={fieldClassName}
                dropdownClassName="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border border-outline-variant/60 bg-white shadow-lg"
                optionClassName="block w-full border-b border-outline-variant/30 px-3 py-2 text-left text-sm transition-colors last:border-0 hover:bg-surface-low"
                placeholder="Digite para filtrar o tipo"
              />
              <button
                type="button"
                onClick={() => openQuickCreateModal("clothings-types", product.id)}
                className="h-10 rounded border border-outline-variant/60 bg-white text-primary"
                aria-label="Cadastrar novo tipo de roupa"
              >
                +
              </button>

              <label htmlFor={`fabric-${product.id}`} className="text-sm text-primary">
                Tecido
              </label>
              <SearchableSelect
                id={`fabric-${product.id}`}
                value={product.fabric}
                onChange={(nextValue) => updateProduct(product.id, "fabric", nextValue)}
                options={fabrics.map((item) => ({ value: item, label: item }))}
                className="relative"
                inputClassName={fieldClassName}
                dropdownClassName="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border border-outline-variant/60 bg-white shadow-lg"
                optionClassName="block w-full border-b border-outline-variant/30 px-3 py-2 text-left text-sm transition-colors last:border-0 hover:bg-surface-low"
                placeholder="Digite para filtrar o tecido"
              />
              <button
                type="button"
                onClick={() => openQuickCreateModal("fabrics", product.id)}
                className="h-10 rounded border border-outline-variant/60 bg-white text-primary"
                aria-label="Cadastrar novo tecido"
              >
                +
              </button>

              <label htmlFor={`color-${product.id}`} className="text-sm text-primary">
                Cor
              </label>
              <SearchableSelect
                id={`color-${product.id}`}
                value={product.color}
                onChange={(nextValue) => updateProduct(product.id, "color", nextValue)}
                options={colors.map((item) => ({ value: item, label: item }))}
                className="relative"
                inputClassName={fieldClassName}
                dropdownClassName="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border border-outline-variant/60 bg-white shadow-lg"
                optionClassName="block w-full border-b border-outline-variant/30 px-3 py-2 text-left text-sm transition-colors last:border-0 hover:bg-surface-low"
                placeholder="Digite para filtrar a cor"
              />
              <button
                type="button"
                onClick={() => openQuickCreateModal("colors", product.id)}
                className="h-10 rounded border border-outline-variant/60 bg-white text-primary"
                aria-label="Cadastrar nova cor"
              >
                +
              </button>
            </div>

            <MeasurementsFields
              contextKey={product.id}
              fieldClassName={fieldClassName}
              measurements={sharedMeasurements}
              measurementOptions={visibleMeasurements}
              extraMeasurements={{
                availableOptions: selectableMeasurements,
                removableKeys,
                onAdd: addExtraMeasurement,
                onRemove: removeExtraMeasurement,
              }}
              onCreateMeasurementRequest={() =>
                openQuickCreateModal("measurement-definitions", product.id)
              }
              onUpdateMeasurement={updateMeasurement}
            />

            <div className="mt-4 rounded border border-outline-variant/60 bg-white p-3">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-sm font-semibold text-primary">
                    Fotos de modelo ou inspiração
                  </p>
                  <p className="mt-1 text-xs text-neutral-600">
                    Adicione até 5 imagens JPG, PNG ou WEBP, com até 5 MB cada.
                  </p>
                </div>

                <label
                  htmlFor={`reference-images-${product.id}`}
                  className={`inline-flex h-10 cursor-pointer items-center justify-center gap-2 rounded border border-primary px-3 text-sm font-semibold text-primary transition-colors hover:bg-surface-low ${
                    uploadingProductIds.has(product.id) ||
                    product.referenceImages.length >= 5
                      ? "pointer-events-none opacity-60"
                      : ""
                  }`}
                >
                  <ImagePlus size={17} aria-hidden="true" />
                  {uploadingProductIds.has(product.id) ? "Enviando..." : "Adicionar fotos"}
                </label>
                <input
                  id={`reference-images-${product.id}`}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  multiple
                  className="sr-only"
                  disabled={
                    uploadingProductIds.has(product.id) ||
                    product.referenceImages.length >= 5
                  }
                  onChange={(event) => {
                    void handleReferenceImagesChange(product.id, event.target.files);
                    event.target.value = "";
                  }}
                />
              </div>

              {referenceImageErrors[product.id] ? (
                <p className="mt-2 text-xs text-[#b42318]">
                  {referenceImageErrors[product.id]}
                </p>
              ) : null}

              {product.referenceImages.length ? (
                <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
                  {product.referenceImages.map((image) => (
                    <div
                      key={image.id}
                      className="overflow-hidden rounded border border-outline-variant/60 bg-surface-lowest"
                    >
                      <div className="aspect-square overflow-hidden">
                        <ReferenceImagePreview
                          imageId={image.id}
                          alt={`Referência ${image.originalName}`}
                        />
                      </div>
                      <div className="flex items-center gap-2 px-2 py-2">
                        <span
                          className="min-w-0 flex-1 truncate text-xs text-neutral-700"
                          title={image.originalName}
                        >
                          {image.originalName}
                        </span>
                        <button
                          type="button"
                          onClick={() => removeReferenceImage(product.id, image.id)}
                          className="rounded p-1 text-[#8f2525] hover:bg-[#fdecec]"
                          aria-label={`Remover ${image.originalName}`}
                        >
                          <Trash2 size={15} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>

            <div className="mt-4 rounded border border-outline-variant/60 bg-white p-3">
              <div className="my-3 grid grid-cols-1 items-center gap-2 md:grid-cols-[110px_1fr] md:items-center">
                <label htmlFor={`details-${product.id}`} className="text-sm text-primary">
                  Detalhes
                </label>
                <input
                  id={`details-${product.id}`}
                  value={product.details}
                  onChange={(e) => updateProduct(product.id, "details", e.target.value)}
                  className={fieldClassName}
                />
              </div>
              <div className="grid grid-cols-1 gap-2 md:grid-cols-[110px_1fr] md:items-center">
                <label htmlFor={`price-${product.id}`} className="text-sm text-primary">
                  Preço R$
                </label>
                <input
                  id={`price-${product.id}`}
                  value={product.price}
                  onChange={(e) => handlePriceChange(product.id, e.target.value)}
                  placeholder="R$ 0,00"
                  className={`${fieldClassName} md:max-w-55`}
                />
              </div>
              <div className="mt-3 grid grid-cols-1 gap-2 md:grid-cols-[110px_1fr] md:items-center">
                <label htmlFor={`discount-${product.id}`} className="text-sm text-primary">
                  Desconto %
                </label>
                <input
                  id={`discount-${product.id}`}
                  type="number"
                  min={0}
                  max={100}
                  step="0.01"
                  value={product.discountPercent}
                  onChange={(e) => updateProduct(product.id, "discountPercent", e.target.value)}
                  placeholder="0"
                  className={`${fieldClassName} md:max-w-55`}
                />
              </div>
            </div>

            <div className="mt-4 space-y-3">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div>
                  <label
                    htmlFor={`status-${product.id}`}
                    className="mb-1 block text-sm text-primary"
                  >
                    Situação
                  </label>
                  <select
                    id={`status-${product.id}`}
                    value={product.status}
                    onChange={(e) => updateProduct(product.id, "status", e.target.value)}
                    className={fieldClassName}
                  >
                    <option value="A PRODUZIR">A PRODUZIR</option>
                    <option value="EM PROVA">EM PROVA</option>
                    <option value="EM AJUSTE">EM AJUSTE</option>
                    <option value="FINALIZADA">FINALIZADA</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor={`fittingDate-${product.id}`}
                    className="mb-1 block text-sm text-primary"
                  >
                    Data Prova
                  </label>
                  <DatePickerInput
                    id={`fittingDate-${product.id}`}
                    value={product.fittingDate}
                    onChange={(nextValue) =>
                      updateProduct(product.id, "fittingDate", nextValue)
                    }
                    format="short"
                    placeholder="dd/mm/aa"
                    className={fieldClassName}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div>
                  <label
                    htmlFor={`seamstress-${product.id}`}
                    className="mb-1 block text-sm text-primary"
                  >
                    Costureira
                  </label>
                  <select
                    id={`seamstress-${product.id}`}
                    value={product.seamstress}
                    onChange={(e) => updateProduct(product.id, "seamstress", e.target.value)}
                    className={fieldClassName}
                  >
                    <option value="">Selecione...</option>
                    {seamstresses.map((item) => (
                      <option key={item.id} value={item.shortName}>
                        {item.shortName}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor={`seamstressCost-${product.id}`}
                    className="mb-1 block text-sm text-primary"
                  >
                    Custo do material
                  </label>
                  <input
                    id={`seamstressCost-${product.id}`}
                    value={product.seamstressCost}
                    onChange={(e) => handleSeamstressCostChange(product.id, e.target.value)}
                    placeholder="R$ 0,00"
                    className={fieldClassName}
                  />
                </div>
              </div>
            </div>
          </div>
        ))}
      </div>

      <CustomerModal
        open={isQuickCreateOpen}
        onClose={closeQuickCreateModal}
        title={`Novo ${quickCreateConfig[quickCreateResource].label}`}
        subtitle="Cadastre uma nova opção sem sair da venda."
      >
        <div className="mx-auto max-w-xl">
          {quickCreateError ? (
            <div className="mb-4 rounded border border-[#c76767] bg-[#fdecec] px-3 py-2 text-sm text-[#7a1717]">
              {quickCreateError}
            </div>
          ) : null}

          <form className="space-y-4" onSubmit={handleQuickCreateSubmit}>
            <div>
              <label className="mb-1 block text-sm text-primary" htmlFor="quick-create-desc">
                Descrição
              </label>
              <input
                id="quick-create-desc"
                value={quickCreateValue}
                onChange={(event) => setQuickCreateValue(event.target.value)}
                placeholder={`Digite o ${quickCreateConfig[quickCreateResource].label}`}
                className={`${fieldClassName} ${
                  quickCreateResource === "measurement-definitions" ? "" : "uppercase"
                }`.trim()}
                autoFocus
                required
              />
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="submit"
                disabled={quickCreateSubmitting}
                className="rounded border border-primary bg-primary px-4 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-70"
              >
                {quickCreateSubmitting ? "Salvando..." : "Salvar"}
              </button>
              <button
                type="button"
                onClick={closeQuickCreateModal}
                className="rounded border border-outline-variant/60 bg-white px-4 py-2 text-sm text-primary"
              >
                Cancelar
              </button>
            </div>
          </form>
        </div>
      </CustomerModal>

      <NoticeToast
        open={Boolean(notice)}
        tone={notice?.tone || "success"}
        title={notice?.title}
        message={notice?.message || ""}
        onClose={() => setNotice(null)}
      />
    </div>
  );
}
