import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Printer } from "lucide-react";
import { Button } from "../components/Button";
import CustomerModal from "../components/CustomerModal";
import NoticeToast from "../components/NoticeToast";
import DatePickerInput from "../components/DatePickerInput";
import SearchableSelect from "../components/SearchableSelect";
import { getRequest, updateRequest } from "../services/request";
import { getUserFacingApiErrorMessage } from "../utils/apiError";
import { formatCurrency } from "../utils/currency";
import { formatSaleItemDescription } from "../utils/saleItemDescription";
import {
  formatLegacyShortDateInput,
} from "../utils/legacyDate";
import {
  downloadWeeklyOrdersPdf,
  type PrintableOrder,
} from "../utils/ordersWeeklyPdf";
import { useCallback, useMemo, useRef } from "react";
import { useSearchParams } from "react-router-dom";

interface ProductOrderRow {
  id: number;
  saleId: number | null;
  description: string;
  customer: string;
  category: string | null;
  productType: string | null;
  productMode?: string | null;
  clothingType: string | null;
  seamstress: string | null;
  status: string | null;
  canUpdateProductionStatus: boolean;
  finalValue: number;
  testDate: string | null;
  createdAt: string;
  qtyStock: number;
  fabric: string | null;
  color: string | null;
  size: string | null;
  details: string;
  measurementsSummary?: string;
}

interface StatusOption {
  id: number;
  desc: string;
}

interface CatalogOption {
  id: number;
  desc: string;
}

interface EmployeeOption {
  idEmployee: number;
  shortName: string;
  fullName: string;
  roleId?: number | null;
  active?: boolean;
}

interface ProductionResponse {
  items: ProductOrderRow[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

const parseDateOnly = (value?: string | null) => {
  const base = String(value || "").slice(0, 10);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(base);
  if (!match) return null;

  return new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    0,
    0,
    0,
    0,
  );
};

const formatDate = (value?: string | null) => {
  const date = parseDateOnly(value);
  if (!date) return "-";

  return new Intl.DateTimeFormat("pt-BR").format(date);
};

const formatCustomerName = (value?: string | null) => {
  const normalized = String(value || "").trim();
  return normalized || "Sem cliente";
};

const formatProductionType = (item: ProductOrderRow) => {
  const normalizedProductType = String(item.productType || "").trim().toLowerCase();

  if (normalizedProductType === "roupa pronta") return "PRONTA";
  if (normalizedProductType === "roupa sob medida") return "SOB MEDIDA";
  if (normalizedProductType === "sob medida") return "SOB MEDIDA";
  if (normalizedProductType === "ajuste") return "AJUSTE";
  if (normalizedProductType === "reforma") return "REFORMA";

  return String(item.productType || "-").trim().toUpperCase() || "-";
};

const getProductionStatusBadgeClassName = (status?: string | null) => {
  const normalized = String(status || "")
    .trim()
    .toLowerCase();

  if (normalized === "entregue") {
    return "bg-[#DFF4E4] text-[#17663A]";
  }

  if (normalized === "produzida") {
    return "bg-[#DDEBFF] text-[#1F4F99]";
  }

  if (normalized === "a produzir") {
    return "bg-[#F5E6A9] text-[#6D5200]";
  }

  if (normalized === "cancelada" || normalized === "atrasada") {
    return "bg-[#F8D7DA] text-[#7A1717]";
  }

  return "bg-gray-200 text-neutral-700";
};

export default function Orders() {
  const pageSize = 10;
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [productionItems, setProductionItems] = useState<ProductOrderRow[]>([]);
  const [statusOptions, setStatusOptions] = useState<StatusOption[]>([]);
  const [productTypeOptions, setProductTypeOptions] = useState<CatalogOption[]>(
    [],
  );
  const [clothingTypeOptions, setClothingTypeOptions] = useState<CatalogOption[]>(
    [],
  );
  const [employeeOptions, setEmployeeOptions] = useState<EmployeeOption[]>([]);
  const [fabricOptions, setFabricOptions] = useState<CatalogOption[]>([]);
  const [colorOptions, setColorOptions] = useState<CatalogOption[]>([]);
  const [sizeOptions, setSizeOptions] = useState<CatalogOption[]>([]);
  const [statusFilter, setStatusFilter] = useState(
    () => searchParams.get("status") || "todos",
  );
  const [productIdFilter, setProductIdFilter] = useState(
    () => searchParams.get("productId") || "",
  );
  const [customerFilter, setCustomerFilter] = useState(
    () => searchParams.get("customer") || "",
  );
  const [startDateFilter, setStartDateFilter] = useState(
    () => formatLegacyShortDateInput(searchParams.get("startDate")) || "",
  );
  const [endDateFilter, setEndDateFilter] = useState(
    () => formatLegacyShortDateInput(searchParams.get("endDate")) || "",
  );
  const [productTypeFilter, setProductTypeFilter] = useState(
    () => searchParams.get("productTypeId") || "",
  );
  const [clothingTypeFilter, setClothingTypeFilter] = useState(
    () => searchParams.get("clothingTypeId") || "",
  );
  const [employeeFilter, setEmployeeFilter] = useState(
    () => searchParams.get("employeeId") || "",
  );
  const [fabricFilter, setFabricFilter] = useState(
    () => searchParams.get("fabricId") || "",
  );
  const [colorFilter, setColorFilter] = useState(
    () => searchParams.get("colorId") || "",
  );
  const [sizeFilter, setSizeFilter] = useState(
    () => searchParams.get("sizeId") || "",
  );
  const [sortBy, setSortBy] = useState(() => {
    const value = String(searchParams.get("sortBy") || "").trim();

    if (value === "testDateAsc" || value === "testDateDesc") {
      return value;
    }

    return "createdAtDesc";
  });
  const [page, setPage] = useState(() => {
    const parsedPage = Number(searchParams.get("page") || "1");
    return Number.isInteger(parsedPage) && parsedPage > 0 ? parsedPage : 1;
  });
  const [totalItems, setTotalItems] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loadingItems, setLoading] = useState(true);
  const [loadedScope, setLoadedScope] = useState("");
  const [listRevision, setListRevision] = useState(0);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [bulkStatusOpen, setBulkStatusOpen] = useState(false);
  const [bulkStatusId, setBulkStatusId] = useState("");
  const [bulkSaving, setBulkSaving] = useState(false);
  const bulkSubmitting = useRef(false);
  const [bulkNotice, setBulkNotice] = useState<{ tone: "success" | "error"; message: string } | null>(null);
  const closeBulkNotice = useCallback(() => setBulkNotice(null), []);
  const [pdfLoading, setPdfLoading] = useState(false);
  const [error, setError] = useState("");
  const [didHydrateFilters, setDidHydrateFilters] = useState(false);
  const [showAdditionalFilters, setShowAdditionalFilters] = useState(false);
  const activeAdditionalFilters = [productIdFilter.trim(), employeeFilter, fabricFilter, colorFilter, sizeFilter].filter(Boolean).length;
  const filteredProductTypeOptions = useMemo(
    () =>
      productTypeOptions.filter((option) => {
        const normalized = String(option.desc || "").trim().toLowerCase();
        return (
          normalized === "ajuste" ||
          normalized === "reforma" ||
          normalized === "sob medida"
        );
      }),
    [productTypeOptions],
  );
  const seamstressOptions = useMemo(
    () =>
      employeeOptions
        .filter((option) => {
          const shortName = String(option.shortName || "").trim();
          return Number(option.roleId) === 3 && option.active === true && Boolean(shortName);
        })
        .sort((left, right) =>
          String(left.shortName || left.fullName || "").localeCompare(
            String(right.shortName || right.fullName || ""),
            "pt-BR",
          ),
        ),
    [employeeOptions],
  );
  const productionReturnTo = useMemo(() => {
    const params = new URLSearchParams();
    params.set("page", String(page));

    if (statusFilter !== "todos") {
      params.set("status", statusFilter);
    }

    if (productIdFilter.trim()) {
      params.set("productId", productIdFilter.trim());
    }

    if (customerFilter.trim()) {
      params.set("customer", customerFilter.trim());
    }

    if (startDateFilter) {
      params.set("startDate", startDateFilter);
    }

    if (endDateFilter) {
      params.set("endDate", endDateFilter);
    }

    if (productTypeFilter) {
      params.set("productTypeId", productTypeFilter);
    }

    if (clothingTypeFilter) {
      params.set("clothingTypeId", clothingTypeFilter);
    }

    if (employeeFilter) {
      params.set("employeeId", employeeFilter);
    }

    if (fabricFilter) {
      params.set("fabricId", fabricFilter);
    }

    if (colorFilter) {
      params.set("colorId", colorFilter);
    }

    if (sizeFilter) {
      params.set("sizeId", sizeFilter);
    }

    if (sortBy !== "createdAtDesc") {
      params.set("sortBy", sortBy);
    }

    return `/producao?${params.toString()}`;
  }, [
    colorFilter,
    clothingTypeFilter,
    customerFilter,
    employeeFilter,
    endDateFilter,
    fabricFilter,
    page,
    productIdFilter,
    productTypeFilter,
    sortBy,
    sizeFilter,
    startDateFilter,
    statusFilter,
  ]);

  const loading = loadingItems || loadedScope !== productionReturnTo;
  const selectableIds = productionItems.filter((item) => item.canUpdateProductionStatus).map((item) => item.id);
  const bulkStatusOptions = statusOptions.filter((status) => !/^cancelad[ao]$/i.test(status.desc.trim()));
  const selectionDisabled = loading || bulkSaving;
  const allItemsSelected = selectableIds.length > 0 && selectedIds.length === selectableIds.length;

  useEffect(() => {
    if (!didHydrateFilters) {
      setDidHydrateFilters(true);
      return;
    }

    setPage(1);
  }, [
    colorFilter,
    clothingTypeFilter,
    customerFilter,
    employeeFilter,
    endDateFilter,
    fabricFilter,
    productIdFilter,
    productTypeFilter,
    sizeFilter,
    startDateFilter,
    statusFilter,
    sortBy,
  ]);

  useEffect(() => {
    const fetchFilterOptions = async () => {
      try {
        const [
          statuses,
          productTypes,
          clothingTypes,
          employees,
          fabrics,
          colors,
          sizes,
        ] = await Promise.all([
          getRequest("/products/status-options"),
          getRequest("/admin/products-types"),
          getRequest("/admin/clothings-types"),
          getRequest("/admin/employees"),
          getRequest("/admin/fabrics"),
          getRequest("/admin/colors"),
          getRequest("/admin/sizes"),
        ]);
        setStatusOptions(Array.isArray(statuses) ? statuses : []);
        setProductTypeOptions(Array.isArray(productTypes) ? productTypes : []);
        setClothingTypeOptions(Array.isArray(clothingTypes) ? clothingTypes : []);
        setEmployeeOptions(Array.isArray(employees) ? employees : []);
        setFabricOptions(Array.isArray(fabrics) ? fabrics : []);
        setColorOptions(Array.isArray(colors) ? colors : []);
        setSizeOptions(Array.isArray(sizes) ? sizes : []);
      } catch {
        setStatusOptions([]);
        setProductTypeOptions([]);
        setClothingTypeOptions([]);
        setEmployeeOptions([]);
        setFabricOptions([]);
        setColorOptions([]);
        setSizeOptions([]);
      }
    };

    void fetchFilterOptions();
  }, []);

  useEffect(() => {
    const params = new URLSearchParams();
    params.set("page", String(page));

    if (statusFilter !== "todos") {
      params.set("status", statusFilter);
    }

    if (productIdFilter.trim()) {
      params.set("productId", productIdFilter.trim());
    }

    if (customerFilter.trim()) {
      params.set("customer", customerFilter.trim());
    }

    if (startDateFilter) {
      params.set("startDate", startDateFilter);
    }

    if (endDateFilter) {
      params.set("endDate", endDateFilter);
    }

    if (productTypeFilter) {
      params.set("productTypeId", productTypeFilter);
    }

    if (clothingTypeFilter) {
      params.set("clothingTypeId", clothingTypeFilter);
    }

    if (employeeFilter) {
      params.set("employeeId", employeeFilter);
    }

    if (fabricFilter) {
      params.set("fabricId", fabricFilter);
    }

    if (colorFilter) {
      params.set("colorId", colorFilter);
    }

    if (sizeFilter) {
      params.set("sizeId", sizeFilter);
    }

    if (sortBy !== "createdAtDesc") {
      params.set("sortBy", sortBy);
    }

    setSearchParams(params, { replace: true });
  }, [
    colorFilter,
    clothingTypeFilter,
    customerFilter,
    employeeFilter,
    endDateFilter,
    fabricFilter,
    page,
    productIdFilter,
    productTypeFilter,
    sortBy,
    setSearchParams,
    sizeFilter,
    startDateFilter,
    statusFilter,
  ]);

  useEffect(() => {
    let cancelled = false;
    const fetchItems = async () => {
      try {
        setLoading(true);
        setError("");
        setSelectedIds([]);
        setBulkStatusOpen(false);

        const params = new URLSearchParams({
          page: String(page),
          pageSize: String(pageSize),
          sortBy,
          productionOnly: "true",
        });

        if (statusFilter !== "todos") {
          params.set("statusId", statusFilter);
        }

        if (productIdFilter.trim()) {
          params.set("productId", productIdFilter.trim());
        }

        if (customerFilter.trim()) {
          params.set("customer", customerFilter.trim());
        }

        if (startDateFilter) {
          params.set("startDate", startDateFilter);
        }

        if (endDateFilter) {
          params.set("endDate", endDateFilter);
        }

        if (productTypeFilter) {
          params.set("productTypeId", productTypeFilter);
        }

        if (clothingTypeFilter) {
          params.set("clothingTypeId", clothingTypeFilter);
        }

        if (employeeFilter) {
          params.set("employeeId", employeeFilter);
        }

        if (fabricFilter) {
          params.set("fabricId", fabricFilter);
        }

        if (colorFilter) {
          params.set("colorId", colorFilter);
        }

        if (sizeFilter) {
          params.set("sizeId", sizeFilter);
        }

        const data = (await getRequest(
          `/products?${params.toString()}`,
        )) as ProductionResponse;
        if (cancelled) return;
        const nextTotalPages = Number(data.totalPages) || 1;
        if (page > nextTotalPages) {
          setPage(nextTotalPages);
          return;
        }
        setProductionItems(Array.isArray(data.items) ? data.items : []);
        setTotalItems(Number(data.total) || 0);
        setTotalPages(nextTotalPages);
      } catch (err: unknown) {
        if (cancelled) return;
        setError(getUserFacingApiErrorMessage(err));
        setProductionItems([]);
        setTotalItems(0);
        setTotalPages(1);
      } finally {
        if (!cancelled) {
          setLoadedScope(productionReturnTo);
          setLoading(false);
        }
      }
    };

    void fetchItems();
    return () => { cancelled = true; };
  }, [
    colorFilter,
    clothingTypeFilter,
    customerFilter,
    employeeFilter,
    endDateFilter,
    fabricFilter,
    listRevision,
    page,
    pageSize,
    productIdFilter,
    productionReturnTo,
    productTypeFilter,
    sortBy,
    sizeFilter,
    startDateFilter,
    statusFilter,
  ]);

  const toggleSelection = (id: number) => {
    if (selectionDisabled || !selectableIds.includes(id)) return;
    setSelectedIds((current) => current.includes(id) ? current.filter((value) => value !== id) : [...current, id]);
  };

  const submitBulkStatus = async () => {
    if (bulkSubmitting.current || loading || selectedIds.length === 0 ||
        !bulkStatusOptions.some((option) => String(option.id) === bulkStatusId)) return;

    bulkSubmitting.current = true;
    setBulkSaving(true);
    setBulkNotice(null);
    try {
      const data = await updateRequest("/products/bulk-status", {
        productIds: selectedIds,
        statusId: Number(bulkStatusId),
      }) as { updatedCount: number };
      setBulkNotice({
        tone: "success",
        message: data.updatedCount === 0
          ? "Os itens selecionados já estavam no status escolhido."
          : data.updatedCount === 1 ? "Status de 1 item alterado." : `Status de ${data.updatedCount} itens alterados.`,
      });
      setSelectedIds([]);
      setBulkStatusOpen(false);
      setLoading(true);
      setListRevision((revision) => revision + 1);
    } catch (err: unknown) {
      setBulkNotice({
        tone: "error",
        message: getUserFacingApiErrorMessage(err, "Não foi possível alterar o status dos itens."),
      });
    } finally {
      bulkSubmitting.current = false;
      setBulkSaving(false);
    }
  };

  const renderItemCheckbox = (order: ProductOrderRow) => (
    <input
      type="checkbox"
      aria-label={`Selecionar item ${order.id}`}
      checked={selectedIds.includes(order.id)}
      disabled={selectionDisabled || !order.canUpdateProductionStatus}
      onChange={() => toggleSelection(order.id)}
      className="size-5 shrink-0 accent-primary disabled:opacity-45"
    />
  );

  const handleDownloadWeeklyPdf = async () => {
    try {
      setPdfLoading(true);
      setError("");
      const params = new URLSearchParams({
        page: "1",
        pageSize: "100",
        sortBy,
        productionOnly: "true",
      });

      if (statusFilter !== "todos") {
        params.set("statusId", statusFilter);
      }

      if (productIdFilter.trim()) {
        params.set("productId", productIdFilter.trim());
      }

      if (customerFilter.trim()) {
        params.set("customer", customerFilter.trim());
      }

      if (startDateFilter) {
        params.set("startDate", startDateFilter);
      }

      if (endDateFilter) {
        params.set("endDate", endDateFilter);
      }

      if (productTypeFilter) {
        params.set("productTypeId", productTypeFilter);
      }

      if (clothingTypeFilter) {
        params.set("clothingTypeId", clothingTypeFilter);
      }

      if (employeeFilter) {
        params.set("employeeId", employeeFilter);
      }

      if (fabricFilter) {
        params.set("fabricId", fabricFilter);
      }

      if (colorFilter) {
        params.set("colorId", colorFilter);
      }

      if (sizeFilter) {
        params.set("sizeId", sizeFilter);
      }

      const summaryFilters: string[] = [];
      if (customerFilter.trim()) {
        summaryFilters.push(`Cliente ${customerFilter.trim()}`);
      }
      if (productIdFilter.trim()) {
        summaryFilters.push(`Pedido ${productIdFilter.trim()}`);
      }
      if (startDateFilter || endDateFilter) {
        summaryFilters.push(
          `Prova ${startDateFilter || "..."} a ${endDateFilter || "..."}`,
        );
      }
      if (statusFilter !== "todos") {
        const selectedStatus = statusOptions.find(
          (status) => String(status.id) === statusFilter,
        );
        if (selectedStatus?.desc) {
          summaryFilters.push(`Status ${selectedStatus.desc}`);
        }
      }
      if (productTypeFilter) {
        const selectedProductType = filteredProductTypeOptions.find(
          (option) => String(option.id) === productTypeFilter,
        );
        if (selectedProductType?.desc) {
          summaryFilters.push(`Tipo ${selectedProductType.desc}`);
        }
      }
      if (clothingTypeFilter) {
        const selectedClothingType = clothingTypeOptions.find(
          (option) => String(option.id) === clothingTypeFilter,
        );
        if (selectedClothingType?.desc) {
          summaryFilters.push(`Roupa ${selectedClothingType.desc}`);
        }
      }
      if (employeeFilter) {
        const selectedEmployee = seamstressOptions.find(
          (option) => String(option.idEmployee) === employeeFilter,
        );
        if (selectedEmployee) {
          summaryFilters.push(
            `Costureira ${String(selectedEmployee.shortName || selectedEmployee.fullName || "").trim()}`,
          );
        }
      }
      if (fabricFilter) {
        const selectedFabric = fabricOptions.find(
          (option) => String(option.id) === fabricFilter,
        );
        if (selectedFabric?.desc) {
          summaryFilters.push(`Tecido ${selectedFabric.desc}`);
        }
      }
      if (colorFilter) {
        const selectedColor = colorOptions.find(
          (option) => String(option.id) === colorFilter,
        );
        if (selectedColor?.desc) {
          summaryFilters.push(`Cor ${selectedColor.desc}`);
        }
      }
      if (sizeFilter) {
        const selectedSize = sizeOptions.find(
          (option) => String(option.id) === sizeFilter,
        );
        if (selectedSize?.desc) {
          summaryFilters.push(`Tam. ${selectedSize.desc}`);
        }
      }

      const firstPage = (await getRequest(
        `/products?${params.toString()}`,
      )) as ProductionResponse;
      let weeklyItems = Array.isArray(firstPage.items)
        ? [...firstPage.items]
        : [];
      const totalWeeklyPages = Number(firstPage.totalPages) || 1;

      for (
        let currentPage = 2;
        currentPage <= totalWeeklyPages;
        currentPage += 1
      ) {
        params.set("page", String(currentPage));
        const nextPage = (await getRequest(
          `/products?${params.toString()}`,
        )) as ProductionResponse;
        if (Array.isArray(nextPage.items)) {
          weeklyItems = [...weeklyItems, ...nextPage.items];
        }
      }

      if (!weeklyItems.length) {
        setError(
          "Nenhum item de produção foi encontrado no período informado para gerar o PDF.",
        );
        return;
      }

      const printableOrders: PrintableOrder[] = weeklyItems.map((item) => ({
        id: item.id,
        customer: item.customer,
        kind:
          item.clothingType || item.productType || item.category || "Produção",
        productionType: formatProductionType(item),
        date: item.testDate || item.createdAt,
        status: item.status || "-",
        total: item.finalValue,
        items: [
          {
            name: item.description,
            quantity: item.qtyStock || 1,
            fabric: item.fabric || "-",
            color: item.color || "-",
            size: item.size || "-",
            seamstress: item.seamstress || "-",
            notes: item.details || undefined,
            measurements: item.measurementsSummary || undefined,
          },
        ],
      }));

      const weekLabel = summaryFilters.length
        ? summaryFilters.join(" | ")
        : "Todos os filtros atuais";

      await downloadWeeklyOrdersPdf({
        orders: printableOrders,
        weekLabel,
        logoUrl: "/manequim.png",
      });
    } catch (err: unknown) {
      setError(
        getUserFacingApiErrorMessage(
          err,
          "Não foi possível gerar o PDF da produção.",
        ),
      );
    } finally {
      setPdfLoading(false);
    }
  };

  const headingText = loading
    ? "Carregando produção..."
    : `${totalItems} item(ns) de produção encontrado(s).`;

  return (
    <div className="w-full min-h-full min-w-0 bg-white p-3 sm:p-5 md:bg-surface-low">
      <div className="mb-5 flex items-start justify-between gap-4">
        <div className="min-w-0 text-left">
          <h1 className="pb-1 pt-8 font-editorial text-[2rem] font-extralight leading-[0.98] tracking-tight text-primary md:text-[2.35rem] md:leading-tight">
            Produção
          </h1>
          <p className="text-sm text-neutral-700">{headingText}</p>
        </div>
        <div className="hidden gap-2 md:flex">
          <Button
            variant="primary"
            size="md"
            className="px-5"
            onClick={() => void handleDownloadWeeklyPdf()}
            disabled={loading || pdfLoading}
          >
            <span className="flex items-center gap-2">
              <Printer size={16} />
              {pdfLoading ? "Gerando PDF..." : "Gerar PDF"}
            </span>
          </Button>
        </div>
      </div>

      <div className="mb-4 flex md:hidden">
        <Button
          variant="secondary"
          size="md"
          className="w-full"
          onClick={() => void handleDownloadWeeklyPdf()}
          disabled={loading || pdfLoading}
        >
          <span className="flex items-center justify-center gap-2">
            <Printer size={16} />
            {pdfLoading ? "Gerando PDF..." : "Gerar PDF"}
          </span>
        </Button>
      </div>

      <div className="mb-4 space-y-4 rounded-xl bg-surface-lowest p-4">
        <div className="grid w-full gap-4 md:grid-cols-2 lg:grid-cols-4">
          <div className="flex flex-col gap-2">
            <label
              htmlFor="orders-clothing-type-filter"
              className="text-sm font-medium text-primary"
            >
              Tipo de serviço
            </label>
            <select
              id="orders-clothing-type-filter"
              value={productTypeFilter}
              onChange={(event) => setProductTypeFilter(event.target.value)}
              className="rounded-md border border-outline-variant/45 bg-white px-3 py-2 text-sm text-neutral-800 outline-none transition focus:border-primary"
            >
              <option value="">Todos</option>
              {filteredProductTypeOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {String(option.desc || "")
                    .trim()
                    .toUpperCase()}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-2">
            <label
              htmlFor="orders-customer-filter"
              className="text-sm font-medium text-primary"
            >
              Cliente
            </label>
            <input
              id="orders-customer-filter"
              value={customerFilter}
              onChange={(event) => setCustomerFilter(event.target.value)}
              placeholder="Nome do cliente"
              className="rounded-md border border-outline-variant/45 bg-white px-3 py-2 text-sm text-neutral-800 outline-none transition focus:border-primary"
            />
          </div>

          <div className="flex flex-col gap-2">
            <label
              htmlFor="orders-start-date-filter"
              className="text-sm font-medium text-primary"
            >
              Data de prova
            </label>
            <DatePickerInput
              id="orders-start-date-filter"
              value={startDateFilter}
              onChange={setStartDateFilter}
              format="short"
              placeholder="dd/mm/aa"
              className="rounded-md border border-outline-variant/45 bg-white px-3 py-2 text-sm text-neutral-800 outline-none transition focus:border-primary"
            />
          </div>

          <div className="flex flex-col gap-2">
            <label
              htmlFor="orders-end-date-filter"
              className="text-sm font-medium text-primary"
            >
              Até
            </label>
            <DatePickerInput
              id="orders-end-date-filter"
              value={endDateFilter}
              onChange={setEndDateFilter}
              format="short"
              placeholder="dd/mm/aa"
              className="rounded-md border border-outline-variant/45 bg-white px-3 py-2 text-sm text-neutral-800 outline-none transition focus:border-primary"
            />
          </div>

          <div className="flex flex-col gap-2">
            <label
              htmlFor="orders-product-type-filter"
              className="text-sm font-medium text-primary"
            >
              Tipo de roupa
            </label>
            <SearchableSelect
              id="orders-product-type-filter"
              value={clothingTypeFilter}
              onChange={setClothingTypeFilter}
              options={clothingTypeOptions.map((option) => ({
                value: String(option.id),
                label: String(option.desc || "").trim().toUpperCase(),
              }))}
              placeholder="Digite para filtrar"
              className="relative"
              inputClassName="rounded-md border border-outline-variant/45 bg-white px-3 py-2 text-sm text-neutral-800 outline-none transition focus:border-primary"
              dropdownClassName="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border border-outline-variant/60 bg-white shadow-lg"
              optionClassName="block w-full border-b border-outline-variant/30 px-3 py-2 text-left text-sm transition-colors last:border-0 hover:bg-surface-low"
              promptMessage="Digite para filtrar os tipos de roupa."
            />
          </div>

          <div className="flex flex-col gap-2">
            <label
              htmlFor="orders-status-filter"
              className="text-sm font-medium text-primary"
            >
              Situação
            </label>
            <select
              id="orders-status-filter"
              value={statusFilter}
              onChange={(event) => {
                setStatusFilter(event.target.value);
                setPage(1);
              }}
              className="rounded-md border border-outline-variant/45 bg-white px-3 py-2 text-sm text-neutral-800 outline-none transition focus:border-primary"
            >
              <option value="todos">Todos</option>
              {statusOptions.map((status) => (
                <option key={status.id} value={status.id}>
                  {status.desc}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-2">
            <label
              htmlFor="orders-sort-filter"
              className="text-sm font-medium text-primary"
            >
              Ordenação
            </label>
            <select
              id="orders-sort-filter"
              value={sortBy}
              onChange={(event) => {
                setSortBy(event.target.value);
                setPage(1);
              }}
              className="rounded-md border border-outline-variant/45 bg-white px-3 py-2 text-sm text-neutral-800 outline-none transition focus:border-primary"
            >
              <option value="createdAtDesc">Mais recentes</option>
              <option value="testDateAsc">Data da prova: mais antiga</option>
              <option value="testDateDesc">Data da prova: mais recente</option>
            </select>
          </div>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          aria-expanded={showAdditionalFilters}
          aria-controls="production-additional-filters"
          onClick={() => setShowAdditionalFilters((current) => !current)}
        >
          {showAdditionalFilters ? "Ocultar filtros extras" : "Mais filtros"}
          {activeAdditionalFilters > 0 && ` (${activeAdditionalFilters})`}
        </Button>
        <div id="production-additional-filters" hidden={!showAdditionalFilters}>
          <div className="grid w-full gap-4 md:grid-cols-2 lg:grid-cols-4">
            <div className="flex flex-col gap-2">
              <label
                htmlFor="orders-product-id-filter"
                className="text-sm font-medium text-primary"
              >
                Código
              </label>
              <input
                id="orders-product-id-filter"
                value={productIdFilter}
                onChange={(event) => setProductIdFilter(event.target.value)}
                placeholder="Id do produto"
                className="rounded-md border border-outline-variant/45 bg-white px-3 py-2 text-sm text-neutral-800 outline-none transition focus:border-primary"
              />
            </div>

            <div className="flex flex-col gap-2">
              <label
                htmlFor="orders-employee-filter"
                className="text-sm font-medium text-primary"
              >
                Costureira
              </label>
              <select
                id="orders-employee-filter"
                value={employeeFilter}
                onChange={(event) => setEmployeeFilter(event.target.value)}
                className="rounded-md border border-outline-variant/45 bg-white px-3 py-2 text-sm text-neutral-800 outline-none transition focus:border-primary"
              >
                <option value="">Todas</option>
                {seamstressOptions.map((option) => (
                  <option key={option.idEmployee} value={option.idEmployee}>
                    {String(option.shortName || option.fullName || "")
                      .trim()
                      .toUpperCase()}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-2">
              <label
                htmlFor="orders-fabric-filter"
                className="text-sm font-medium text-primary"
              >
                Tecido
              </label>
              <SearchableSelect
                id="orders-fabric-filter"
                value={fabricFilter}
                onChange={setFabricFilter}
                options={fabricOptions.map((option) => ({
                  value: String(option.id),
                  label: String(option.desc || "").trim(),
                }))}
                placeholder="Digite para filtrar"
                className="relative"
                inputClassName="rounded-md border border-outline-variant/45 bg-white px-3 py-2 text-sm text-neutral-800 outline-none transition focus:border-primary"
                dropdownClassName="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border border-outline-variant/60 bg-white shadow-lg"
                optionClassName="block w-full border-b border-outline-variant/30 px-3 py-2 text-left text-sm transition-colors last:border-0 hover:bg-surface-low"
                promptMessage="Digite para filtrar os tecidos."
              />
            </div>

            <div className="flex flex-col gap-2">
              <label
                htmlFor="orders-color-filter"
                className="text-sm font-medium text-primary"
              >
                Cor
              </label>
              <SearchableSelect
                id="orders-color-filter"
                value={colorFilter}
                onChange={setColorFilter}
                options={colorOptions.map((option) => ({
                  value: String(option.id),
                  label: String(option.desc || "").trim(),
                }))}
                placeholder="Digite para filtrar"
                className="relative"
                inputClassName="rounded-md border border-outline-variant/45 bg-white px-3 py-2 text-sm text-neutral-800 outline-none transition focus:border-primary"
                dropdownClassName="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border border-outline-variant/60 bg-white shadow-lg"
                optionClassName="block w-full border-b border-outline-variant/30 px-3 py-2 text-left text-sm transition-colors last:border-0 hover:bg-surface-low"
                promptMessage="Digite para filtrar as cores."
              />
            </div>

            <div className="flex flex-col gap-2">
              <label
                htmlFor="orders-size-filter"
                className="text-sm font-medium text-primary"
              >
                Tamanho
              </label>
              <SearchableSelect
                id="orders-size-filter"
                value={sizeFilter}
                onChange={setSizeFilter}
                options={sizeOptions.map((option) => ({
                  value: String(option.id),
                  label: String(option.desc || "").trim(),
                }))}
                placeholder="Digite para filtrar"
                className="relative"
                inputClassName="rounded-md border border-outline-variant/45 bg-white px-3 py-2 text-sm text-neutral-800 outline-none transition focus:border-primary"
                dropdownClassName="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border border-outline-variant/60 bg-white shadow-lg"
                optionClassName="block w-full border-b border-outline-variant/30 px-3 py-2 text-left text-sm transition-colors last:border-0 hover:bg-surface-low"
                promptMessage="Digite para filtrar os tamanhos."
              />
            </div>
          </div>
        </div>
      </div>

      {error ? (
        <div className="mb-4 rounded border border-[#c76767] bg-[#fdecec] px-4 py-3 text-sm text-[#7a1717]">
          {error}
        </div>
      ) : null}

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <input
          type="checkbox"
          aria-label="Selecionar todos nesta página"
          checked={allItemsSelected}
          disabled={selectionDisabled || selectableIds.length === 0}
          ref={(checkbox) => {
            if (checkbox) checkbox.indeterminate = selectedIds.length > 0 && !allItemsSelected;
          }}
          onChange={(event) => setSelectedIds(event.currentTarget.checked ? selectableIds : [])}
          className="size-5 shrink-0 accent-primary disabled:opacity-45"
        />
        {selectedIds.length > 0 && (
          <span className="text-sm text-neutral-700" role="status">
            {selectedIds.length === 1 ? "1 item selecionado" : `${selectedIds.length} itens selecionados`}
          </span>
        )}
        <Button
          type="button"
          size="sm"
          disabled={selectionDisabled || selectedIds.length === 0 || bulkStatusOptions.length === 0}
          onClick={() => { setBulkStatusId(""); setBulkNotice(null); setBulkStatusOpen(true); }}
        >
          Alterar status
        </Button>
      </div>

      <div className="hidden w-full overflow-x-auto md:block">
        <table className="mt-2 min-w-[1180px] w-full table-fixed border-separate border-spacing-y-2">
          <thead className="bg-[#dbd1d1] rounded-t-md">
            <tr className="text-left">
              <th className="w-12"><span className="sr-only">Seleção</span></th>
              <th className="w-[8%] px-4 pt-2 font-editorial text-[1.2rem] text-primary">
                Código
              </th>
              <th className="w-[23%] px-4 pt-2 font-editorial text-[1.2rem] text-primary">
                Descrição
              </th>
              <th className="w-[10%] px-4 pt-2 font-editorial text-[1.2rem] text-primary">
                Tipo
              </th>
              <th className="w-[24%] px-4 pt-2 font-editorial text-[1.2rem] text-primary">
                Cliente
              </th>
              <th className="w-[10%] whitespace-nowrap px-4 pt-2 font-editorial text-[1.2rem] text-primary">
                Data Prova
              </th>
              <th className="w-[9%] px-4 pt-2 font-editorial text-[1.2rem] text-primary">
                Costureira
              </th>
              <th className="w-[12%] px-4 pt-2 font-editorial text-[1.2rem] text-primary">
                Status
              </th>
              <th className="w-[8%] px-4 pt-2 font-editorial text-[1.2rem] text-primary text-right">
                Valor
              </th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td
                  colSpan={9}
                  className="bg-surface-lowest px-4 py-6 text-center text-sm text-neutral-700"
                >
                  Carregando produção...
                </td>
              </tr>
            ) : productionItems.length === 0 ? (
              <tr>
                <td
                  colSpan={9}
                  className="bg-surface-lowest px-4 py-6 text-center text-sm text-neutral-700"
                >
                  Nenhum item em produção cadastrado
                </td>
              </tr>
            ) : (
              productionItems.map((order) => (
                <tr
                  key={order.id}
                  className="cursor-pointer bg-surface-lowest transition-colors hover:bg-surface"
                  onClick={() =>
                    navigate(
                      `/pedido/${order.id}?returnTo=${encodeURIComponent(
                        productionReturnTo,
                      )}`,
                    )
                  }
                >
                  <td className="px-3 py-3 text-center" onClick={(event) => event.stopPropagation()}>
                    {renderItemCheckbox(order)}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-[14px] font-semibold text-primary">
                    {order.id}
                  </td>
                  <td className="px-4 py-3 text-[14px] uppercase text-neutral-700">
                    <div
                      className="max-w-[280px] truncate whitespace-nowrap"
                      title={formatSaleItemDescription(order)}
                    >
                      {formatSaleItemDescription(order)}
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-[14px] font-semibold uppercase text-neutral-700">
                    {formatProductionType(order)}
                  </td>
                  <td className="px-4 py-3 text-[14px] uppercase text-neutral-700">
                    <div
                      className="max-w-[260px] truncate whitespace-nowrap"
                      title={formatCustomerName(order.customer)}
                    >
                      {formatCustomerName(order.customer)}
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-[14px] text-neutral-700">
                    {formatDate(order.testDate)}
                  </td>
                  <td className="px-4 py-3 text-[14px] uppercase text-neutral-700">
                    <div
                      className="truncate whitespace-nowrap"
                      title={order.seamstress || "-"}
                    >
                      {order.seamstress || "-"}
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-[14px] text-neutral-700">
                    <span
                      className={`inline-flex rounded-full px-3 py-1 text-[12px] font-semibold uppercase tracking-[0.08em] ${getProductionStatusBadgeClassName(
                        order.status,
                      )}`}
                    >
                      {order.status || "-"}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-right text-[14px] font-semibold text-primary">
                    {formatCurrency(order.finalValue)}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="mt-2 w-full min-w-0 divide-y divide-outline-variant/35 bg-white md:hidden">
        {loading ? (
          <div className="px-4 py-6 text-center text-sm text-neutral-700">
            Carregando produção...
          </div>
        ) : productionItems.length === 0 ? (
          <div className="px-4 py-6 text-center text-sm text-neutral-700">
            Nenhum item em produção cadastrado
          </div>
        ) : (
          productionItems.map((order) => (
            <div key={order.id} className="flex items-start">
              <div className="pb-4 pl-4 pt-4">{renderItemCheckbox(order)}</div>
              <button
                type="button"
                className="min-w-0 flex-1 px-4 py-4 text-left"
                onClick={() =>
                  navigate(
                    `/pedido/${order.id}?returnTo=${encodeURIComponent(
                      productionReturnTo,
                    )}`,
                  )
                }
              >
                <p className="text-xs uppercase text-neutral-700">
                  Código: {order.id}
                </p>
                <p className="text-xs uppercase text-neutral-700">
                  Descrição: {formatSaleItemDescription(order)}
                </p>
                <p className="text-sm font-semibold uppercase text-primary">
                  {formatCustomerName(order.customer)}
                </p>
                <p className="text-xs font-semibold uppercase text-neutral-700">
                  Tipo produção: {formatProductionType(order)}
                </p>
                <p className="text-xs text-neutral-700">
                  Data Prova: {formatDate(order.testDate)}
                </p>
                <p className="text-xs uppercase text-neutral-700">
                  Costureira: {order.seamstress || "-"}
                </p>
                <p className="text-xs text-neutral-700">
                  Status:{" "}
                  <span
                    className={`inline-flex rounded-full px-2.5 py-1 text-[11px] font-semibold uppercase tracking-[0.08em] ${getProductionStatusBadgeClassName(
                      order.status,
                    )}`}
                  >
                    {order.status || "-"}
                  </span>
                </p>
                <p className="mt-1 text-sm font-semibold text-primary">
                  {formatCurrency(order.finalValue)}
                </p>
              </button>
            </div>
          ))
        )}
      </div>

      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-neutral-700">
          Página {page} de {totalPages}
        </p>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="flex items-center gap-2">
            <label
              htmlFor="production-page-select"
              className="text-sm text-neutral-700"
            >
              Ir para:
            </label>
            <select
              id="production-page-select"
              value={String(page)}
              onChange={(e) => setPage(Number(e.target.value))}
              disabled={loading || bulkSaving || totalPages <= 1}
              className="h-9 rounded border border-outline-variant/50 bg-white px-3 text-sm text-primary disabled:opacity-60"
            >
              {Array.from({ length: totalPages }, (_, index) => {
                const pageOption = index + 1;
                return (
                  <option key={pageOption} value={pageOption}>
                    Página {pageOption}
                  </option>
                );
              })}
            </select>
          </div>
          <div className="flex gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setPage((current) => Math.max(1, current - 1))}
              disabled={loading || bulkSaving || page <= 1}
            >
              Anterior
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                setPage((current) => Math.min(totalPages, current + 1))
              }
              disabled={loading || bulkSaving || page >= totalPages}
            >
              Próxima
            </Button>
          </div>
        </div>
      </div>
      <CustomerModal
        open={bulkStatusOpen}
        title="Alterar status"
        subtitle={selectedIds.length === 1 ? "1 item selecionado" : `${selectedIds.length} itens selecionados`}
        size="sm"
        onClose={() => { if (!bulkSubmitting.current) setBulkStatusOpen(false); }}
      >
        <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); void submitBulkStatus(); }}>
          <label className="block text-sm font-semibold text-primary" htmlFor="production-bulk-status">Novo status</label>
          <select
            id="production-bulk-status"
            value={bulkStatusId}
            onChange={(event) => setBulkStatusId(event.target.value)}
            disabled={bulkSaving}
            required
            className="w-full rounded-md border border-outline-variant/45 bg-white px-3 py-2 text-sm text-primary"
          >
            <option value="">Selecione um status</option>
            {bulkStatusOptions.map((status) => <option key={status.id} value={status.id}>{status.desc}</option>)}
          </select>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="secondary" disabled={bulkSaving} onClick={() => setBulkStatusOpen(false)}>Voltar</Button>
            <Button type="submit" disabled={!bulkStatusId || loading} isLoading={bulkSaving}>Confirmar alteração</Button>
          </div>
        </form>
      </CustomerModal>
      {bulkNotice && (
        <NoticeToast open title="Produção" tone={bulkNotice.tone} message={bulkNotice.message} onClose={closeBulkNotice} />
      )}
    </div>
  );
}
