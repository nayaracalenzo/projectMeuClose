import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Eye, EyeClosed } from "lucide-react";
import { Button } from "../components/Button";
import CustomerModal from "../components/CustomerModal";
import ReceiptExcessModal, {
  ReceiptBreakdownDetails,
  type ReceiptBreakdown,
  type ReceiptExcessChoice,
} from "../components/ReceiptExcessModal";
import GlobalMutationLoadingOverlay from "../components/GlobalMutationLoadingOverlay";
import { useMutationLoading } from "../contexts/MutationLoadingContext";
import DatePickerInput from "../components/DatePickerInput";
import NoticeToast from "../components/NoticeToast";
import SearchableSelect from "../components/SearchableSelect";
import {
  deleteRequest,
  getRequest,
  postRequest,
  updateRequest,
} from "../services/request";
import { getUserFacingApiErrorMessage } from "../utils/apiError";
import {
  formatCurrency,
  formatCurrencyInput,
  formatCurrencyValue,
  parseCurrencyToNumber,
} from "../utils/currency";
import {
} from "../utils/legacyDate";

type ReceivableFilter =
  | "A_RECEBER"
  | "ATRASADAS"
  | "VENCE_HOJE"
  | "A_VENCER"
  | "RECEBIDAS"
  | "TODAS";

interface ReceivableRow {
  deletionAuditId?: number | null;
  waivedAmount?: number;
  id: number;
  receivableCreatedAt: string | null;
  customerId: number | null;
  supplierId: number | null;
  debtorType: string;
  operatorLabel: string | null;
  customerName: string;
  supplierName: string | null;
  originType: "CUSTOMER" | "SUPPLIER" | "CARD_OPERATOR";
  originName: string;
  saleId: number | null;
  parcela: string;
  interestBaseDate: string;
  dueDate: string;
  status: string;
  filter: ReceivableFilter;
  paymentTypeId: number | null;
  paymentTypeName: string | null;
  amount: number;
  paidAmount: number;
  receivedAmount?: number;
  paymentBreakdown?: ReceiptBreakdown | null;
  lastPaidAt: string | null;
  openAmount: number;
}

interface DeletionPreview {
  installmentId: number;
  saleId: number | null;
  amount: number;
  paidAmount: number;
  waivedAmount: number;
  openAmountBefore: number;
  openAmountAfter: number;
  previewToken: string;
}

interface PaymentTypeOption {
  id: number;
  name: string;
  kind?: string;
}

interface FinancialTargetHint {
  targetType: "CASH" | "BANK";
}

interface CustomerOption {
  id: number;
  name: string;
}

interface CustomersResponse {
  items?: Array<{
    id: number;
    fullName?: string | null;
    companyName?: string | null;
  }>;
}

interface ReceivablesResponse {
  items: ReceivableRow[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  summary: {
    totalOpen: number;
    totalReceived: number;
  };
}

interface InstallmentReceiptOption {
  id: number;
  amount: number;
  paidAt: string;
  referenceCode: string | null;
  receiptType: string;
  paymentBreakdown?: ReceiptBreakdown | null;
  paymentType: {
    id: number;
    name: string;
  } | null;
}

interface CashSessionSummary {
  id: number;
  openedAt: string;
  expectedBalance: number;
  notes: string | null;
  pendingPreviousDay: boolean;
}

interface CashSessionStatusResponse {
  currentSession: CashSessionSummary | null;
  lastClosedSession?: CashSessionSummary | null;
  hasOpenSession: boolean;
  pendingPreviousDay: boolean;
}

type ToastState = {
  open: boolean;
  tone: "success" | "warning" | "error";
  title?: string;
  message: string;
};

const PAGE_SIZE = 10;
const HIDDEN_VALUE = "R$ •••••";
const EMPTY_TOAST: ToastState = {
  open: false,
  tone: "success",
  message: "",
};

const filterOptions: Array<{ value: ReceivableFilter; label: string }> = [
  { value: "A_RECEBER", label: "A Receber" },
  { value: "ATRASADAS", label: "Atrasadas" },
  { value: "VENCE_HOJE", label: "Vence Hoje" },
  { value: "A_VENCER", label: "A Vencer" },
  { value: "RECEBIDAS", label: "Recebidas" },
  { value: "TODAS", label: "Todas" },
];

const formatDate = (value?: string | null) => {
  if (!value) return "-";
  return new Intl.DateTimeFormat("pt-BR").format(new Date(value));
};

const getCurrentDateInputValue = () => toIsoDate(new Date());

const toIsoDate = (value: Date) => value.toISOString().slice(0, 10);

const normalizeCustomerDisplayName = (value: string | null | undefined) => {
  const normalized = String(value || "").trim();
  return normalized ? normalized.toUpperCase() : "SEM NOME";
};

const mapCustomerOptions = (data: CustomersResponse | unknown): CustomerOption[] => {
  const items = Array.isArray((data as CustomersResponse)?.items)
    ? ((data as CustomersResponse).items || [])
    : [];

  return items
    .map((item) => {
      const id = Number(item.id);
      const name = normalizeCustomerDisplayName(
        item.fullName || item.companyName || `Cliente ${item.id}`,
      );

      if (!Number.isInteger(id) || !name) {
        return null;
      }

      return { id, name };
    })
    .filter(Boolean) as CustomerOption[];
};

const toCustomerSearchableOptions = (options: CustomerOption[] = []) =>
  options.map((option) => ({
    value: String(option.id),
    label: option.name,
  }));

const normalizePaymentTypeLabel = (value: string) =>
  String(value || "")
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase();

const resolveSettlementTarget = (paymentType?: PaymentTypeOption | null) => {
  if (paymentType?.kind) {
    return paymentType.kind === "CASH" || paymentType.kind === "BOOKLET" ? "CAIXA" : "BANCO";
  }
  const normalized = normalizePaymentTypeLabel(paymentType?.name || "");

  if (normalized === "DINHEIRO" || normalized === "CARNE") {
    return "CAIXA";
  }

  return "BANCO";
};

const getReceivableOriginName = (row: ReceivableRow) =>
  normalizeCustomerDisplayName(
    row.originName || row.supplierName || row.operatorLabel || row.customerName,
  );

const getReceivableHistoryColumnValue = (row: ReceivableRow) =>
  row.saleId ? `VENDA ${row.saleId}` : "-";

const renderStatus = (row: ReceivableRow) => {
  if (row.deletionAuditId) return "Excluída";
  if (row.status === "CANCELLED") return "Cancelada";
  if (row.filter === "RECEBIDAS") return "Recebida";
  if (row.filter === "VENCE_HOJE") return "Vence hoje";
  if (row.filter === "A_VENCER") return "A vencer";
  if (row.filter === "ATRASADAS") return "Atrasada";
  return "A receber";
};

const getStatusTagClassName = (row: ReceivableRow) => {
  if (row.status === "CANCELLED") {
    return "border border-neutral-300 bg-neutral-100 text-neutral-600";
  }

  if (row.filter === "RECEBIDAS") {
    return "border border-[#B8D9C0] bg-[#E7F6EB] text-[#21663B]";
  }

  if (row.filter === "ATRASADAS") {
    return "border border-[#E8B8BE] bg-[#FBE8EB] text-[#A12837]";
  }

  return "border border-[#B8D2F6] bg-[#E8F1FF] text-[#1E5AA5]";
};

const getHistoryLabel = (row: ReceivableRow) => {
  if (row.saleId) {
    return `VENDA ${row.saleId} - SALDO`;
  }

  return `PARCELA ${row.parcela} - SALDO`;
};

const calculateOverdueDays = (dueDate: string, paymentDate: string) => {
  const diff = Date.parse(paymentDate.slice(0, 10)) - Date.parse(dueDate.slice(0, 10));
  return Number.isFinite(diff) ? Math.max(0, diff / 86400000) : 0;
};

export default function ReceivablesPage() {
  const [searchParams] = useSearchParams();
  const initialSearchParam = String(searchParams.get("search") || "").trim();
  const [filter, setFilter] = useState<ReceivableFilter>("A_RECEBER");
  const [search, setSearch] = useState(initialSearchParam);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [rows, setRows] = useState<ReceivableRow[]>([]);
  const [paymentTypes, setPaymentTypes] = useState<PaymentTypeOption[]>([]);
  const [customers, setCustomers] = useState<CustomerOption[]>([]);
  const [page, setPage] = useState(1);
  const [totalRows, setTotalRows] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [summary, setSummary] = useState({ totalOpen: 0, totalReceived: 0 });
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [toast, setToast] = useState<ToastState>(EMPTY_TOAST);
  const [showSummaryValues, setShowSummaryValues] = useState(false);
  const [selectedRowId, setSelectedRowId] = useState<number | null>(null);
  const [receivableFormOpen, setReceivableFormOpen] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deleteReason, setDeleteReason] = useState("");
  const [deletionPreview, setDeletionPreview] = useState<DeletionPreview | null>(null);
  const [deletionPreviewLoading, setDeletionPreviewLoading] = useState(false);
  const { mutationLoading } = useMutationLoading();
  const deletionBusy = mutationLoading || deletionPreviewLoading;
  const [receivableFormMode, setReceivableFormMode] = useState<
    "create" | "edit"
  >("create");
  const [quitModalOpen, setQuitModalOpen] = useState(false);
  const [formCustomerId, setFormCustomerId] = useState("");
  const [formPaymentTypeId, setFormPaymentTypeId] = useState("");
  const [formAmount, setFormAmount] = useState("");
  const [formDueDate, setFormDueDate] = useState(() => toIsoDate(new Date()));
  const [formPaidAt, setFormPaidAt] = useState(() => toIsoDate(new Date()));
  const [receiptPaymentTypeId, setReceiptPaymentTypeId] = useState("");
  const [receiptAmount, setReceiptAmount] = useState("");
  const [receiptPaidAt, setReceiptPaidAt] = useState(() =>
    toIsoDate(new Date()),
  );
  const [receiptReferenceCode, setReceiptReferenceCode] = useState("");
  const [discardInterest, setDiscardInterest] = useState(false);
  const [receiptConfirmOpen, setReceiptConfirmOpen] = useState(false);
  const [receiptSaving, setReceiptSaving] = useState(false);
  const receiptSubmitting = useRef(false);
  const [receiptHistory, setReceiptHistory] = useState<InstallmentReceiptOption[] | null>(null);
  const [receiptHistoryLoading, setReceiptHistoryLoading] = useState(false);
  const [cashSessionStatus, setCashSessionStatus] =
    useState<CashSessionStatusResponse | null>(null);
  const [openCashModalOpen, setOpenCashModalOpen] = useState(false);
  const [rolloverCashModalOpen, setRolloverCashModalOpen] = useState(false);
  const [cashSessionNotes, setCashSessionNotes] = useState("");
  const [cashSessionLoading, setCashSessionLoading] = useState(false);
  const [reverseReceiptModalOpen, setReverseReceiptModalOpen] = useState(false);
  const [reverseReceiptReason, setReverseReceiptReason] = useState("");
  const [reverseReceiptOptions, setReverseReceiptOptions] = useState<
    InstallmentReceiptOption[]
  >([]);
  const [reverseReceiptId, setReverseReceiptId] = useState("");
  const [customerSearchTerm, setCustomerSearchTerm] = useState("");
  const currentCashLaunchDateLabel = formatDate(getCurrentDateInputValue());
  const previousCashLaunchDateLabel = cashSessionStatus?.currentSession
    ? formatDate(cashSessionStatus.currentSession.openedAt)
    : "-";
  const customerSearchableOptions = useMemo(
    () => toCustomerSearchableOptions(customers),
    [customers],
  );

  useEffect(() => {
    const nextSearch = String(searchParams.get("search") || "").trim();
    setSearch(nextSearch);
  }, [searchParams]);

  useEffect(() => {
    setPage(1);
  }, [filter, search, startDate, endDate]);

  const fetchRows = useCallback(async () => {
    try {
      setLoading(true);
      setMessage("");

      const params = new URLSearchParams({
        status: filter,
        page: String(page),
        pageSize: String(PAGE_SIZE),
      });

      if (search.trim()) params.set("search", search.trim());
      if (startDate) params.set("startDate", startDate);
      if (endDate) params.set("endDate", endDate);

      const data = (await getRequest(
        `/receivables?${params.toString()}`,
      )) as ReceivablesResponse;

      setRows(Array.isArray(data.items) ? data.items : []);
      setTotalRows(Number(data.total) || 0);
      setTotalPages(Number(data.totalPages) || 1);
      setSummary({
        totalOpen: Number(data.summary?.totalOpen || 0),
        totalReceived: Number(data.summary?.totalReceived || 0),
      });
    } catch (error) {
      console.error("Erro ao buscar contas a receber", error);
      setRows([]);
      setTotalRows(0);
      setTotalPages(1);
      setSummary({ totalOpen: 0, totalReceived: 0 });
      setMessage("Não foi possível carregar os recebimentos.");
    } finally {
      setLoading(false);
    }
  }, [endDate, filter, page, search, startDate]);

  useEffect(() => {
    fetchRows();
  }, [fetchRows]);

  useEffect(() => {
    const fetchPaymentTypes = async () => {
      try {
        const data = (await getRequest(
          "/payment-types",
        )) as PaymentTypeOption[];
        setPaymentTypes(Array.isArray(data) ? data : []);
      } catch (error) {
        console.error("Erro ao buscar formas de pagamento", error);
      }
    };

    fetchPaymentTypes();
  }, []);

  useEffect(() => {
    const fetchCustomers = async () => {
      try {
        const params = new URLSearchParams({
          page: "1",
          pageSize: "20",
          status: "ativo",
        });

        if (customerSearchTerm.trim()) {
          params.set("search", customerSearchTerm.trim());
        }

        const data = (await getRequest(
          `/clients?${params.toString()}`,
        )) as CustomersResponse;

        setCustomers(mapCustomerOptions(data));
      } catch (error) {
        console.error("Erro ao buscar clientes", error);
        setCustomers([]);
      }
    };

    fetchCustomers();
  }, [customerSearchTerm]);

  useEffect(() => {
    if (selectedRowId && !rows.some((row) => row.id === selectedRowId)) {
      setSelectedRowId(null);
      setQuitModalOpen(false);
    }
  }, [rows, selectedRowId]);

  const selectedRow = rows.find((row) => row.id === selectedRowId) || null;
  const canEditSelectedRow = Boolean(
    selectedRow &&
    selectedRow.status !== "CANCELLED" &&
    !selectedRow.deletionAuditId &&
    selectedRow.id !== 0,
  );
  const canReverseSelectedReceipt = Boolean(
    selectedRow &&
    selectedRow.status !== "CANCELLED" && !selectedRow.deletionAuditId &&
    selectedRow.id > 0 &&
    selectedRow.saleId &&
    selectedRow.paidAmount > 0,
  );
  const canDeleteSelectedRow = Boolean(selectedRow && selectedRow.id > 0 &&
    selectedRow.status !== "CANCELLED" && !selectedRow.deletionAuditId && selectedRow.openAmount > 0);

  const overdueDays = useMemo(() => {
    if (!selectedRow) return 0;
    return calculateOverdueDays(
      selectedRow.interestBaseDate || selectedRow.dueDate,
      receiptPaidAt,
    );
  }, [receiptPaidAt, selectedRow]);

  const currentInterest = useMemo(() => {
    if (!selectedRow || discardInterest || overdueDays <= 0) return 0;
    const principalCents = Math.round(selectedRow.openAmount * 100);
    return Math.round(principalCents * overdueDays / 500) / 100;
  }, [discardInterest, overdueDays, selectedRow]);

  const amountDue = useMemo(() => {
    if (!selectedRow) return 0;
    return Number((selectedRow.openAmount + currentInterest).toFixed(2));
  }, [currentInterest, selectedRow]);

  const settledAmount = useMemo(() => {
    const paidAmount = parseCurrencyToNumber(receiptAmount);
    return Number(Math.min(Math.max(paidAmount, 0), amountDue).toFixed(2));
  }, [amountDue, receiptAmount]);

  const changeAmount = useMemo(() => {
    const paidAmount = parseCurrencyToNumber(receiptAmount);
    return Number(Math.max(paidAmount - amountDue, 0).toFixed(2));
  }, [amountDue, receiptAmount]);
  const hasChange = changeAmount > 0;

  const principalRemainingAfterPayment = useMemo(() => {
    if (!selectedRow) return 0;
    return Number(
      Math.max(selectedRow.openAmount - settledAmount, 0).toFixed(2),
    );
  }, [selectedRow, settledAmount]);

  const handleSelectRow = (rowId: number) => {
    setSelectedRowId((current) => (current === rowId ? null : rowId));
  };

  const handleToggleRowSelection = (rowId: number) => {
    setSelectedRowId((current) => (current === rowId ? null : rowId));
  };

  const resetReceivableForm = () => {
    setFormCustomerId("");
    setFormPaymentTypeId("");
    setFormAmount("");
    setFormDueDate(toIsoDate(new Date()));
    setFormPaidAt(toIsoDate(new Date()));
    setCustomerSearchTerm("");
    setReceivableFormMode("create");
  };

  const handleOpenCreateReceivable = () => {
    resetReceivableForm();
    setReceivableFormOpen(true);
  };

  const handleOpenEditReceivable = () => {
    if (!selectedRow || !canEditSelectedRow) return;

    setReceivableFormMode("edit");
    setFormCustomerId(
      selectedRow.customerId ? String(selectedRow.customerId) : "",
    );
    setFormPaymentTypeId(
      selectedRow.paymentTypeId ? String(selectedRow.paymentTypeId) : "",
    );
    setFormAmount(formatCurrencyValue(selectedRow.amount));
    setFormDueDate(selectedRow.dueDate.slice(0, 10));
    setFormPaidAt(
      selectedRow.lastPaidAt?.slice(0, 10) || toIsoDate(new Date()),
    );
    setReceivableFormOpen(true);
  };

  const handleSubmitReceivable = async () => {
    const amount = parseCurrencyToNumber(formAmount);
    const today = getCurrentDateInputValue();
    const isEditingReceiptDate =
      receivableFormMode === "edit" &&
      Boolean(selectedRow?.lastPaidAt || (selectedRow?.id ?? 0) < 0);

    if (isEditingReceiptDate && formPaidAt > today) {
      setMessage("A data de recebimento não pode ser futura.");
      return;
    }

    if (
      !formPaymentTypeId ||
      (receivableFormMode === "create" && (!formCustomerId || amount <= 0)) ||
      (receivableFormMode === "edit" && selectedRow?.id !== undefined && selectedRow.id < 0
        ? !formPaidAt
        : !formDueDate) ||
      (receivableFormMode === "edit" && Boolean(selectedRow?.lastPaidAt) && !formPaidAt)
    ) {
      setMessage(
        receivableFormMode === "create"
          ? "Informe cliente, forma, valor e vencimento."
          : "Informe a forma e as datas obrigatórias.",
      );
      return;
    }

    try {
      if (receivableFormMode === "create") {
        await postRequest("/receivables", {
          customerId: Number(formCustomerId),
          paymentTypeId: Number(formPaymentTypeId),
          amount,
          dueDate: formDueDate,
        });
        setMessage("Conta a receber criada com sucesso.");
      } else {
        if (!selectedRow) return;

        await updateRequest(`/receivables/${selectedRow.id}`, {
          paymentTypeId: Number(formPaymentTypeId),
          dueDate: formDueDate,
          paidAt: selectedRow.lastPaidAt ? formPaidAt : null,
        });
        setMessage("Conta a receber alterada com sucesso.");
      }

      setReceivableFormOpen(false);
      setSelectedRowId(null);
      resetReceivableForm();
      await fetchRows();
    } catch (error: unknown) {
      setMessage(
        getUserFacingApiErrorMessage(
          error,
          receivableFormMode === "create"
            ? "Não foi possível criar a conta a receber."
            : "Não foi possível alterar a conta a receber.",
        ),
      );
    }
  };

  const handleDeleteReceivable = () => {
    if (!selectedRow || !canDeleteSelectedRow || deletionBusy) return;

    setDeleteReason("");
    setDeletionPreview(null);
    setDeleteConfirmOpen(true);
  };

  const handlePreviewDeletion = async () => {
    if (!selectedRow || !canDeleteSelectedRow || !deleteReason.trim() || deletionBusy) return;
    setDeletionPreviewLoading(true);
    try {
      const preview: DeletionPreview = await getRequest(`/receivables/${selectedRow.id}/deletion-preview`);
      setDeletionPreview(preview);
    } catch (error: unknown) {
      setMessage(getUserFacingApiErrorMessage(error, "Não foi possível consultar o saldo atualizado."));
    } finally {
      setDeletionPreviewLoading(false);
    }
  };

  const handleConfirmDeleteReceivable = async () => {
    if (!selectedRow || !canDeleteSelectedRow || !deletionPreview || deletionBusy) return;
    const reason = deleteReason.trim();
    if (!reason) {
      setMessage("Informe o motivo da exclusão.");
      return;
    }

    try {
      await deleteRequest(`/receivables/${deletionPreview.installmentId}`, {
        reason, previewToken: deletionPreview.previewToken,
      });
      setMessage("Conta a receber excluída com sucesso.");
      setDeleteConfirmOpen(false);
      setDeletionPreview(null);
      setDeleteReason("");
      setReceivableFormOpen(false);
      setSelectedRowId(null);
      resetReceivableForm();
      await fetchRows();
    } catch (error: unknown) {
      setMessage(
        getUserFacingApiErrorMessage(
          error,
          "Não foi possível excluir a conta a receber.",
        ),
      );
      // Refresh the snapshot after a failure; never resend automatically.
      setDeletionPreviewLoading(true);
      try {
        setDeletionPreview(await getRequest(`/receivables/${deletionPreview.installmentId}/deletion-preview`));
      } catch (refreshError: unknown) {
        setDeletionPreview(null);
        setDeleteConfirmOpen(false);
        setMessage(getUserFacingApiErrorMessage(refreshError, "Não foi possível atualizar a simulação."));
      } finally {
        setDeletionPreviewLoading(false);
      }
    }
  };

  const handleOpenQuitModal = () => {
    if (!selectedRow || selectedRow.status === "CANCELLED" || selectedRow.deletionAuditId) return;

    const today = toIsoDate(new Date());
    setReceiptPaymentTypeId(
      selectedRow.paymentTypeId ? String(selectedRow.paymentTypeId) : "",
    );
    setReceiptPaidAt(today);
    setDiscardInterest(false);
    setReceiptAmount("");
    setReceiptReferenceCode("");
    setReceiptConfirmOpen(false);
    setQuitModalOpen(true);
  };

  const handleReverseLatestReceipt = async () => {
    if (!selectedRow || !canReverseSelectedReceipt) return;

    try {
      await postRequest(
        `/receivables/${selectedRow.id}/reverse-latest-receipt`,
        {
          reason: reverseReceiptReason.trim(),
          paymentReceiptId: reverseReceiptId ? Number(reverseReceiptId) : null,
        },
      );
      setMessage("Baixa ajustada com sucesso.");
      setReverseReceiptModalOpen(false);
      setReverseReceiptReason("");
      setReverseReceiptId("");
      setReverseReceiptOptions([]);
      setSelectedRowId(null);
      await fetchRows();
    } catch (error: unknown) {
      setMessage(
        getUserFacingApiErrorMessage(
          error,
          "Nao foi possivel ajustar a baixa do recebimento.",
        ),
      );
    }
  };

  const resetQuitFlow = () => {
    setReceiptConfirmOpen(false);
    setQuitModalOpen(false);
    setSelectedRowId(null);
    setReceiptPaymentTypeId("");
    setReceiptAmount("");
    setReceiptReferenceCode("");
    setDiscardInterest(false);
  };

  const handleCloseReceiptConfirmation = () => {
    if (hasChange) {
      setReceiptConfirmOpen(false);
      return;
    }

    resetQuitFlow();
  };

  // const handleOpenReverseReceiptModal = async () => {
  //   if (!selectedRow || !canReverseSelectedReceipt) return;

  //   try {
  //     const data = (await getRequest(
  //       `/receivables/${selectedRow.id}/receipts`,
  //     )) as {
  //       receipts?: InstallmentReceiptOption[];
  //     };
  //     const receipts = Array.isArray(data?.receipts) ? data.receipts : [];
  //     setReverseReceiptOptions(receipts);
  //     setReverseReceiptId(receipts[0]?.id ? String(receipts[0].id) : "");
  //     setReverseReceiptReason("");
  //     setReverseReceiptModalOpen(true);
  //   } catch (error: unknown) {
  //     setMessage(
  //       getUserFacingApiErrorMessage(
  //         error,
  //         "Nao foi possivel carregar os recebimentos da parcela.",
  //       ),
  //     );
  //   }
  // };

  const handleRegisterReceipt = async () => {
    if (!selectedRow) return;

    if (!receiptPaymentTypeId) {
      setMessage("Selecione a forma de pagamento para quitar o recebimento.");
      return;
    }

    if (!receiptPaidAt) {
      setMessage("Informe a data do pagamento.");
      return;
    }

    if (receiptPaidAt > getCurrentDateInputValue()) {
      setMessage("A data de recebimento não pode ser futura.");
      return;
    }

    if (parseCurrencyToNumber(receiptAmount) <= 0) {
      setMessage("Informe um valor pago maior que zero.");
      return;
    }

    const selectedPaymentType =
      paymentTypes.find((item) => String(item.id) === receiptPaymentTypeId) ||
      null;
    const selectedSettlementTarget = resolveSettlementTarget(selectedPaymentType);

    if (
      !(await ensureCashSessionBeforeStoreCashSettlement(
        selectedSettlementTarget === "CAIXA" ? { targetType: "CASH" } : null,
      ))
    ) {
      return;
    }

    setReceiptConfirmOpen(true);
  };

  const ensureCashSessionBeforeStoreCashSettlement = async (
    financialAccount: FinancialTargetHint | null,
  ) => {
    if (!financialAccount || financialAccount.targetType !== "CASH") {
      return true;
    }

    try {
      const data = await getRequest("/cash/session-status");
      const parsed = (data as CashSessionStatusResponse) || null;
      setCashSessionStatus(parsed);

      if (parsed?.currentSession?.pendingPreviousDay) {
        setCashSessionNotes(parsed.currentSession.notes || "");
        setRolloverCashModalOpen(true);
        return false;
      }

      if (!parsed?.hasOpenSession) {
        setCashSessionNotes("");
        setOpenCashModalOpen(true);
        return false;
      }

      return true;
    } catch (error: unknown) {
      setCashSessionStatus(null);
      setToast({
        open: true,
        tone: "error",
        title: "Conta a receber",
        message: getUserFacingApiErrorMessage(
          error,
          "Nao foi possivel verificar o caixa.",
        ),
      });
      return false;
    }
  };

  const handleRolloverCashSession = async () => {
    try {
      setCashSessionLoading(true);
      await postRequest("/cash/sessions/rollover", {
        notes: cashSessionNotes.trim() || null,
      });

      const updated = await getRequest("/cash/session-status");
      setCashSessionStatus((updated as CashSessionStatusResponse) || null);
      setRolloverCashModalOpen(false);
      setToast({
        open: true,
        tone: "success",
        title: "Caixa atualizado",
        message:
          "O caixa pendente foi encerrado e o caixa do dia foi aberto. Agora voce pode continuar com a quitacao.",
      });
    } catch (error: unknown) {
      setToast({
        open: true,
        tone: "error",
        title: "Nao foi possivel atualizar",
        message: getUserFacingApiErrorMessage(
          error,
          "Nao foi possivel encerrar e abrir o caixa.",
        ),
      });
    } finally {
      setCashSessionLoading(false);
    }
  };

  const handleOpenCashSession = async () => {
    try {
      setCashSessionLoading(true);
      await postRequest("/cash/sessions/open", {
        notes: cashSessionNotes.trim() || null,
      });

      const updated = await getRequest("/cash/session-status");
      setCashSessionStatus((updated as CashSessionStatusResponse) || null);
      setOpenCashModalOpen(false);
      setToast({
        open: true,
        tone: "success",
        title: "Caixa aberto",
        message:
          "O caixa da loja foi aberto. Agora voce pode continuar com a quitacao.",
      });
    } catch (error: unknown) {
      setToast({
        open: true,
        tone: "error",
        title: "Nao foi possivel abrir",
        message: getUserFacingApiErrorMessage(
          error,
          "Nao foi possivel abrir o caixa.",
        ),
      });
    } finally {
      setCashSessionLoading(false);
    }
  };

  const handleOpenReceiptHistory = async () => {
    if (!selectedRow || receiptHistoryLoading) return;
    if (selectedRow.id < 0) {
      setReceiptHistory([{
        id: -selectedRow.id,
        amount: selectedRow.paidAmount,
        paidAt: selectedRow.lastPaidAt || selectedRow.dueDate,
        referenceCode: null,
        receiptType: selectedRow.parcela,
        paymentType: null,
        paymentBreakdown: selectedRow.paymentBreakdown,
      }]);
      return;
    }
    setReceiptHistoryLoading(true);
    try {
      const data = await getRequest(`/receivables/${selectedRow.id}/receipts`) as {
        receipts: InstallmentReceiptOption[];
      };
      setReceiptHistory(data.receipts);
    } catch (error: unknown) {
      setMessage(getUserFacingApiErrorMessage(error, "Não foi possível consultar os recebimentos."));
    } finally {
      setReceiptHistoryLoading(false);
    }
  };

  const handleConfirmRegisterReceipt = async (choice?: ReceiptExcessChoice) => {
    if (!selectedRow || receiptSubmitting.current || (hasChange && !choice)) return;

    receiptSubmitting.current = true;
    setReceiptSaving(true);
    try {
      await postRequest(`/receivables/${selectedRow.id}/receipts`, {
        paymentTypeId: Number(receiptPaymentTypeId),
        amount: parseCurrencyToNumber(receiptAmount),
        expectedAmountDue: amountDue,
        ...choice,
        paidAt: receiptPaidAt,
        referenceCode: receiptReferenceCode || null,
        discardInterest,
      });

      setToast({
        open: true,
        tone: "success",
        title: "Conta a receber",
        message: "Recebimento registrado com sucesso.",
      });
      resetQuitFlow();
      await fetchRows();
    } catch (error: unknown) {
      setReceiptConfirmOpen(false);
      setToast({
        open: true,
        tone: "error",
        title: "Conta a receber",
        message: getUserFacingApiErrorMessage(
          error,
          "Não foi possível quitar o recebimento.",
        ),
      });
      setMessage(
        getUserFacingApiErrorMessage(
          error,
          "Não foi possível quitar o recebimento.",
        ),
      );
      await fetchRows();
    } finally {
      receiptSubmitting.current = false;
      setReceiptSaving(false);
    }
  };

  return (
    <div className="w-full min-h-full min-w-0 bg-white p-3 sm:p-5 md:bg-surface-low">
      <h1 className="mb-3 pb-1 pt-8 font-editorial text-[2rem] font-extralight leading-[0.98] tracking-tight text-primary md:text-[2.35rem] md:leading-tight">
        A Receber
      </h1>

      <CustomerModal
        open={receivableFormOpen}
        onClose={() => {
          setReceivableFormOpen(false);
          resetReceivableForm();
        }}
        title={
          receivableFormMode === "create"
            ? "Incluir conta a receber"
            : "Alterar conta a receber"
        }
        subtitle="Preencha os dados da conta a receber."
      >
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div>
            <label className="mb-1 block text-sm font-semibold text-primary">
              {receivableFormMode === "edit" ? "Origem" : "Cliente"}
            </label>
            {receivableFormMode === "edit" && selectedRow ? (
              <input
                value={getReceivableOriginName(selectedRow)}
                disabled
                className="h-11 w-full rounded border border-outline-variant/60 bg-surface-low px-3 text-[15px] text-neutral-700"
              />
            ) : (
              <SearchableSelect
                id="receivable-customer-modal"
                value={formCustomerId}
                options={customerSearchableOptions}
                onChange={setFormCustomerId}
                onSearchChange={setCustomerSearchTerm}
                className="relative"
                inputClassName="h-11 w-full rounded border border-outline-variant/60 bg-white px-3 text-[15px] text-primary outline-none transition focus:border-primary"
                dropdownClassName="absolute z-20 mt-1 max-h-60 w-full overflow-auto rounded border border-outline-variant/60 bg-white shadow-lg"
                optionClassName="block w-full px-3 py-2 text-left text-sm text-primary hover:bg-surface-low"
                placeholder="Digite para filtrar"
                emptyMessage="Nenhum cliente encontrado."
              />
            )}
          </div>
          <div>
            <label className="mb-1 block text-sm font-semibold text-primary">
              {receivableFormMode === "edit" && selectedRow?.lastPaidAt
                ? "Forma de recebimento"
                : "Forma prevista"}
            </label>
            <select
              value={formPaymentTypeId}
              onChange={(e) => setFormPaymentTypeId(e.target.value)}
              className="h-11 w-full rounded border border-outline-variant/60 bg-white px-3 text-[15px] text-primary"
            >
              <option value="">Selecione...</option>
              {paymentTypes.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-sm font-semibold text-primary">
              Valor
            </label>
            <input
              type="text"
              inputMode="numeric"
              value={formAmount}
              onChange={(e) => setFormAmount(formatCurrencyInput(e.target.value))}
              disabled={receivableFormMode === "edit"}
              placeholder="R$ 0,00"
              className="h-11 w-full rounded border border-outline-variant/60 bg-white px-3 text-[15px] text-primary"
            />
          </div>
          {receivableFormMode === "create" || (selectedRow?.id || 0) > 0 ? <div>
            <label className="mb-1 block text-sm font-semibold text-primary">
              Vencimento
            </label>
            <DatePickerInput
              value={formDueDate}
              onChange={setFormDueDate}
              format="iso"
              className="h-11 w-full rounded border border-outline-variant/60 bg-white px-3 text-[15px] text-primary"
            />
          </div> : null}
          {receivableFormMode === "edit" && selectedRow?.lastPaidAt ? (
            <div>
              <label className="mb-1 block text-sm font-semibold text-primary">
                Data do recebimento
              </label>
              <DatePickerInput
                value={formPaidAt}
                onChange={setFormPaidAt}
                format="iso"
                max={getCurrentDateInputValue()}
                className="h-11 w-full rounded border border-outline-variant/60 bg-white px-3 text-[15px] text-primary"
              />
            </div>
          ) : null}
        </div>
        <div className="mt-4 flex gap-2">
          <button
            type="button"
            onClick={handleSubmitReceivable}
            className="rounded bg-primary px-4 py-2 text-sm font-medium text-white"
          >
            {receivableFormMode === "create"
              ? "Gravar conta a receber"
              : "Salvar alteração"}
          </button>
          <button
            type="button"
            onClick={() => {
              setReceivableFormOpen(false);
              resetReceivableForm();
            }}
            className="rounded border border-outline-variant/60 bg-white px-4 py-2 text-sm font-medium text-primary"
          >
            Cancelar
          </button>
        </div>
      </CustomerModal>

      <div className="mb-5 flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div className="flex flex-col gap-2">
          <label className="text-sm font-semibold text-primary">Visão</label>
          <select
            value={filter}
            onChange={(e) => setFilter(e.target.value as ReceivableFilter)}
            className="h-11 min-w-52 rounded border border-outline-variant/60 bg-white px-3 text-[15px] text-primary"
          >
            {filterOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>

        <div className="w-full md:max-w-md">
          <label className="mb-2 block text-sm font-semibold text-primary">
            Buscar recebimento
          </label>
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Origem, parcela ou forma de pagamento"
            className="h-11 w-full rounded border border-outline-variant/60 bg-white px-3 text-[15px] text-primary"
          />
        </div>

        <div className="flex flex-col gap-3 md:flex-row">
          <div>
            <label className="mb-2 block text-sm font-semibold text-primary">
              De
            </label>
            <DatePickerInput
              value={startDate}
              onChange={setStartDate}
              format="short"
              placeholder="dd/mm/aa"
              className="h-11 min-w-44 rounded border border-outline-variant/60 bg-white px-3 text-[15px] text-primary"
            />
          </div>

          <div>
            <label className="mb-2 block text-sm font-semibold text-primary">
              Até
            </label>
            <DatePickerInput
              value={endDate}
              onChange={setEndDate}
              format="short"
              placeholder="dd/mm/aa"
              className="h-11 min-w-44 rounded border border-outline-variant/60 bg-white px-3 text-[15px] text-primary"
            />
          </div>
        </div>
      </div>

      <div className="mb-4">
        <div className="mb-2 flex justify-end">
          <button
            type="button"
            aria-label={
              showSummaryValues ? "Ocultar valores" : "Mostrar valores"
            }
            onClick={() => setShowSummaryValues((current) => !current)}
            className="text-neutral-600 transition hover:text-primary"
          >
            {showSummaryValues ? <Eye size={18} /> : <EyeClosed size={18} />}
          </button>
        </div>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div className="bg-surface-lowest p-4">
            <p className="text-xs uppercase text-neutral-700">
              Saldo em aberto
            </p>
            <p className="text-lg font-semibold text-primary">
              {showSummaryValues
                ? formatCurrency(summary.totalOpen)
                : HIDDEN_VALUE}
            </p>
          </div>
          <div className="bg-surface-lowest p-4">
            <p className="text-xs uppercase text-neutral-700">Recebido</p>
            <p className="text-lg font-semibold text-primary">
              {showSummaryValues
                ? formatCurrency(summary.totalReceived)
                : HIDDEN_VALUE}
            </p>
          </div>
        </div>
      </div>

      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-neutral-700">
          {loading
            ? "Carregando recebimentos..."
            : `${totalRows} recebimento(s) encontrado(s).`}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={handleOpenCreateReceivable}
          >
            Incluir
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={handleOpenEditReceivable}
            disabled={!canEditSelectedRow}
          >
            Alterar
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={handleDeleteReceivable}
            disabled={!canDeleteSelectedRow || deletionBusy}
          >
            Excluir
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={handleOpenQuitModal}
            disabled={!selectedRow || selectedRow.openAmount <= 0}
          >
            Quitar
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={handleOpenReceiptHistory}
            disabled={!selectedRow || selectedRow.paidAmount <= 0 || receiptHistoryLoading}
          >
            Ver recebimentos
          </Button>
          {/* <Button
            variant="secondary"
            size="sm"
            onClick={handleOpenReverseReceiptModal}
            disabled={!canReverseSelectedReceipt}
          >
            Ajustar baixa
          </Button> */}
        </div>
      </div>

      {message ? (
        <p className="mb-4 text-sm text-neutral-700">{message}</p>
      ) : null}

      <div className="grid gap-3 md:hidden">
        {loading ? (
          <div className="rounded border border-outline-variant/45 bg-surface-lowest px-4 py-4 text-sm text-neutral-700">
            Carregando...
          </div>
        ) : rows.length === 0 ? (
          <div className="rounded border border-outline-variant/45 bg-surface-lowest px-4 py-4 text-sm text-neutral-700">
            Nenhum recebimento encontrado.
          </div>
        ) : (
          rows.map((row) => (
            <button
              key={row.id}
              type="button"
              onClick={() => handleSelectRow(row.id)}
              className={`rounded border px-4 py-4 text-left transition-colors ${
                selectedRowId === row.id
                  ? "border-primary/50 bg-surface"
                  : "border-outline-variant/45 bg-surface-lowest"
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs uppercase tracking-[0.08em] text-neutral-700">
                    {getReceivableHistoryColumnValue(row)}
                  </p>
                  <p className="mt-1 truncate text-sm font-semibold text-primary">
                    {getReceivableOriginName(row)}
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={selectedRowId === row.id}
                  onChange={() => handleToggleRowSelection(row.id)}
                  onClick={(event) => event.stopPropagation()}
                  aria-label={`Selecionar recebimento ${getReceivableOriginName(row)}`}
                  className="mt-1 h-4 w-4 shrink-0 cursor-pointer rounded border border-outline-variant/60 accent-primary"
                />
              </div>

              <div className="mt-3 flex flex-wrap gap-2">
                <span
                  className={`inline-flex min-w-20 justify-center rounded-full px-2 py-1 text-[12px] font-semibold uppercase tracking-[0.08em] ${getStatusTagClassName(
                    row,
                  )}`}
                >
                  {renderStatus(row)}
                </span>
                <span className="rounded-full bg-white px-2 py-1 text-[12px] font-medium text-neutral-700">
                  Parcela {row.parcela}
                </span>
              </div>

              <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
                <div>
                  <p className="text-xs uppercase tracking-[0.08em] text-neutral-700">
                    Data Emissão
                  </p>
                  <p className="mt-1 text-primary">
                    {formatDate(row.receivableCreatedAt)}
                  </p>
                </div>
                <div>
                  <p className="text-xs uppercase tracking-[0.08em] text-neutral-700">
                    Vencimento
                  </p>
                  <p className="mt-1 text-primary">{formatDate(row.dueDate)}</p>
                </div>
                <div>
                  <p className="text-xs uppercase tracking-[0.08em] text-neutral-700">
                    Recebimento
                  </p>
                  <p className="mt-1 text-primary">{formatDate(row.lastPaidAt)}</p>
                </div>
                <div>
                  <p className="text-xs uppercase tracking-[0.08em] text-neutral-700">
                    Forma
                  </p>
                  <p className="mt-1 text-primary">{row.paymentTypeName || "-"}</p>
                </div>
                <div>
                  <p className="text-xs uppercase tracking-[0.08em] text-neutral-700">
                    Valor
                  </p>
                  <p className="mt-1 text-primary">{formatCurrency(row.amount)}</p>
                </div>
                <div>
                  <p className="text-xs uppercase tracking-[0.08em] text-neutral-700">
                    Recebido
                  </p>
                  <p className="mt-1 text-primary">
                    {formatCurrency(row.receivedAmount ?? row.paidAmount)}
                  </p>
                </div>
              </div>

              <div className="mt-4 rounded bg-white px-3 py-2">
                <p className="text-xs uppercase tracking-[0.08em] text-neutral-700">
                  Saldo
                </p>
                <p className="mt-1 text-base font-semibold text-primary">
                  {formatCurrency(row.openAmount)}
                </p>
              </div>
            </button>
          ))
        )}
      </div>

      <div className="hidden overflow-x-auto md:block">
        <table className="mt-2 min-w-345 w-full table-fixed border-separate border-spacing-y-2">
          <thead className="bg-[#dbd1d1] rounded-t-md">
            <tr className="text-left">
              <th className="w-12 px-4 pt-2" aria-label="Selecionar registro" />
              <th className="w-32.5 px-4 pt-2 font-editorial text-[1.2rem] text-primary text-nowrap">
                Data Emissão
              </th>
              <th className="w-35 whitespace-nowrap px-4 pt-2 font-editorial text-[1.2rem] text-primary">
                Histórico
              </th>
              <th className="w-[24%] px-4 pt-2 font-editorial text-[1.2rem] text-primary">
                Origem
              </th>
              <th className="w-22.5 px-4 pt-2 font-editorial text-[1.2rem] text-primary">
                Parcela
              </th>
              <th className="w-32.5 px-4 pt-2 font-editorial text-[1.2rem] text-primary">
                Vencimento
              </th>
              <th className="w-32.5 px-4 pt-2 font-editorial text-[1.2rem] text-primary">
                Recebimento
              </th>
              <th className="w-30 px-4 pt-2 font-editorial text-[1.2rem] text-primary">
                Status
              </th>
              <th className="w-25 px-4 pt-2 font-editorial text-[1.2rem] text-primary">
                Forma
              </th>
              <th className="w-27.5 px-4 pt-2 text-right font-editorial text-[1.2rem] text-primary">
                Valor
              </th>
              <th className="w-30 px-4 pt-2 text-right font-editorial text-[1.2rem] text-primary">
                Recebido
              </th>
              <th className="w-30 px-4 pt-2 text-right font-editorial text-[1.2rem] text-primary">
                Saldo
              </th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr className="bg-surface-lowest">
                <td colSpan={12} className="px-4 py-4 text-sm text-neutral-700">
                  Carregando...
                </td>
              </tr>
            ) : rows.length === 0 ? (
              <tr className="bg-surface-lowest">
                <td colSpan={12} className="px-4 py-4 text-sm text-neutral-700">
                  Nenhum recebimento encontrado.
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr
                  key={row.id}
                  onClick={() => handleSelectRow(row.id)}
                  className={`cursor-pointer transition-colors ${row.deletionAuditId ? "opacity-45 " : ""}${
                    selectedRowId === row.id
                      ? "bg-surface"
                      : "bg-surface-lowest hover:bg-surface"
                  }`}
                >
                  <td className="px-4 py-3 text-center">
                    <input
                      type="checkbox"
                      checked={selectedRowId === row.id}
                      onChange={() => handleToggleRowSelection(row.id)}
                      onClick={(event) => event.stopPropagation()}
                      aria-label={`Selecionar recebimento ${getReceivableOriginName(row)}`}
                      className="h-4 w-4 cursor-pointer rounded border border-outline-variant/60 accent-primary"
                    />
                  </td>
                  <td className="px-4 py-3 text-[14px] text-neutral-700">
                    {formatDate(row.receivableCreatedAt)}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-[14px] text-neutral-700">
                    {getReceivableHistoryColumnValue(row)}
                  </td>
                  <td className="px-4 py-3 text-[14px] text-neutral-700">
                    <span className="block overflow-hidden text-ellipsis whitespace-nowrap">
                      {getReceivableOriginName(row)}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-[14px] text-neutral-700">
                    {row.parcela}
                  </td>
                  <td className="px-4 py-3 text-[14px] text-neutral-700">
                    {formatDate(row.dueDate)}
                  </td>
                  <td className="px-4 py-3 text-[14px] text-neutral-700">
                    {formatDate(row.lastPaidAt)}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-[14px] text-neutral-700">
                    <span
                      className={`inline-flex min-w-20 whitespace-nowrap justify-center rounded-full px-2 py-1 text-[12px] font-semibold uppercase tracking-[0.08em] ${getStatusTagClassName(
                        row,
                      )}`}
                    >
                      {renderStatus(row)}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-[14px] text-neutral-700">
                    {row.paymentTypeName || "-"}
                  </td>
                  <td className="px-4 py-3 text-right text-[14px] text-neutral-700">
                    {formatCurrency(row.amount)}
                  </td>
                  <td className="px-4 py-3 text-right text-[14px] text-neutral-700">
                    {formatCurrency(row.receivedAmount ?? row.paidAmount)}
                  </td>
                  <td className="px-4 py-3 text-right text-[14px] font-semibold text-primary">
                    {formatCurrency(row.openAmount)}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-neutral-700">
          Página {page} de {totalPages}
        </p>
        <div className="flex gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setPage((current) => Math.max(1, current - 1))}
            disabled={loading || page <= 1}
          >
            Anterior
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() =>
              setPage((current) => Math.min(totalPages, current + 1))
            }
            disabled={loading || page >= totalPages}
          >
            Próxima
          </Button>
        </div>
      </div>

      <CustomerModal
        open={
          quitModalOpen && Boolean(selectedRow) && !(receiptConfirmOpen && hasChange)
        }
        onClose={resetQuitFlow}
        title="Quitação de Conta a Receber"
        subtitle="Confira os dados da conta e informe os dados do pagamento."
      >
        {selectedRow ? (
          <div className="space-y-6">
            <section className="rounded-lg border border-outline-variant/35 bg-surface-lowest p-4">
              <h3 className="mb-4 text-sm font-semibold uppercase tracking-[0.08em] text-primary">
                Dados
              </h3>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div>
                  <label className="mb-1 block text-sm font-semibold text-primary">
                    Data emissão
                  </label>
                  <input
                    value={formatDate(selectedRow.receivableCreatedAt)}
                    readOnly
                    className="h-11 w-full rounded border border-outline-variant/60 bg-white px-3 text-[15px] text-primary"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-semibold text-primary">
                    Conta
                  </label>
                  <input
                    value="VENDA"
                    readOnly
                    className="h-11 w-full rounded border border-outline-variant/60 bg-white px-3 text-[15px] text-primary"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-semibold text-primary">
                    Tipo doc.
                  </label>
                  <input
                    value={selectedRow.paymentTypeName || "-"}
                    readOnly
                    className="h-11 w-full rounded border border-outline-variant/60 bg-white px-3 text-[15px] text-primary"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-semibold text-primary">
                    Nr. doc.
                  </label>
                  <input
                    value={selectedRow.parcela}
                    readOnly
                    className="h-11 w-full rounded border border-outline-variant/60 bg-white px-3 text-[15px] text-primary"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-semibold text-primary">
                    Cliente
                  </label>
                  <input
                    value={getReceivableOriginName(selectedRow)}
                    readOnly
                    className="h-11 w-full rounded border border-outline-variant/60 bg-white px-3 text-[15px] text-primary"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-semibold text-primary">
                    Histórico
                  </label>
                  <input
                    value={getHistoryLabel(selectedRow)}
                    readOnly
                    className="h-11 w-full rounded border border-outline-variant/60 bg-white px-3 text-[15px] text-primary"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-semibold text-primary">
                    Data venc.
                  </label>
                  <input
                    value={formatDate(selectedRow.dueDate)}
                    readOnly
                    className="h-11 w-full rounded border border-outline-variant/60 bg-white px-3 text-[15px] text-primary"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-semibold text-primary">
                    Valor
                  </label>
                  <input
                    value={formatCurrency(selectedRow.openAmount)}
                    readOnly
                    className="h-11 w-full rounded border border-outline-variant/60 bg-white px-3 text-[15px] text-primary"
                  />
                </div>
              </div>
            </section>

            <section className="rounded-lg border border-outline-variant/35 bg-surface-lowest p-4">
              <h3 className="mb-4 text-sm font-semibold uppercase tracking-[0.08em] text-primary">
                Dados do pagamento
              </h3>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div>
                  <label className="mb-1 block text-sm font-semibold text-primary">
                    Data pgto
                  </label>
                  <DatePickerInput
                    value={receiptPaidAt}
                    onChange={setReceiptPaidAt}
                    format="iso"
                    max={getCurrentDateInputValue()}
                    className="h-11 w-full rounded border border-outline-variant/60 bg-white px-3 text-[15px] text-primary"
                  />
                </div>
                <div className="flex items-end">
                  <p className="text-sm text-[#9F1D1D]">
                    Dias de atraso:{" "}
                    <span className="font-semibold">{overdueDays}</span>
                  </p>
                </div>
                <div>
                  <label className="mb-1 block text-sm font-semibold text-primary">
                    Juros atual
                  </label>
                  <input
                    value={formatCurrency(currentInterest)}
                    readOnly
                    className="h-11 w-full rounded border border-outline-variant/60 bg-white px-3 text-[15px] text-primary"
                  />
                </div>
                <div className="flex items-end">
                  <p className="text-sm text-[#1E4FA3]">
                    Taxa mensal: <span className="font-semibold">6,00%</span>
                  </p>
                </div>
                <div className="md:col-span-2">
                  <label className="inline-flex items-center gap-2 text-sm font-semibold text-primary">
                    <input
                      type="checkbox"
                      checked={discardInterest}
                      onChange={(e) => setDiscardInterest(e.target.checked)}
                      className="h-4 w-4 rounded border border-outline-variant/60 accent-primary"
                    />
                    Descartar juros
                  </label>
                </div>
                <div>
                  <label className="mb-1 block text-sm font-semibold text-primary">
                    Valor devido
                  </label>
                  <input
                    value={formatCurrency(amountDue)}
                    readOnly
                    className="h-11 w-full rounded border border-outline-variant/60 bg-white px-3 text-[15px] text-primary"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-semibold text-primary">
                    Valor pago
                  </label>
                  <input
                    value={receiptAmount}
                    onChange={(e) =>
                      setReceiptAmount(formatCurrencyInput(e.target.value))
                    }
                    placeholder="R$ 0,00"
                    className="h-11 w-full rounded border border-outline-variant/60 bg-white px-3 text-[15px] font-semibold text-primary"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-semibold text-primary">
                    Troco
                  </label>
                  <input
                    value={formatCurrency(changeAmount)}
                    readOnly
                    className="h-11 w-full rounded border border-outline-variant/60 bg-white px-3 text-[15px] text-primary"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-semibold text-primary">
                    Portador
                  </label>
                  <input
                    value={getReceivableOriginName(selectedRow)}
                    readOnly
                    className="h-11 w-full rounded border border-outline-variant/60 bg-white px-3 text-[15px] text-primary"
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="mb-1 block text-sm font-semibold text-primary">
                    Forma de pgto
                  </label>
                  <select
                    value={receiptPaymentTypeId}
                    onChange={(e) => setReceiptPaymentTypeId(e.target.value)}
                    className="h-11 w-full rounded border border-outline-variant/60 bg-white px-3 text-[15px] text-primary"
                  >
                    <option value="">Selecione...</option>
                    {paymentTypes.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="md:col-span-2">
                  <label className="mb-1 block text-sm font-semibold text-primary">
                    Referência
                  </label>
                  <input
                    value={receiptReferenceCode}
                    onChange={(e) => setReceiptReferenceCode(e.target.value)}
                    placeholder="Opcional"
                    className="h-11 w-full rounded border border-outline-variant/60 bg-white px-3 text-[15px] text-primary"
                  />
                </div>
              </div>
            </section>

            <div className="flex gap-2">
              <Button
                variant="primary"
                size="sm"
                onClick={handleRegisterReceipt}
                disabled={
                  !receiptPaymentTypeId ||
                  settledAmount <= 0
                }
              >
                Gravar
              </Button>
              <Button variant="secondary" size="sm" onClick={resetQuitFlow}>
                Cancelar
              </Button>
            </div>
          </div>
        ) : null}
      </CustomerModal>

      {receiptConfirmOpen && selectedRow && hasChange && (
        <ReceiptExcessModal
          due={amountDue}
          delivered={parseCurrencyToNumber(receiptAmount)}
          destination={resolveSettlementTarget(
            paymentTypes.find((type) => String(type.id) === receiptPaymentTypeId),
          ) === "CAIXA" ? "no caixa" : "no banco"}
          busy={receiptSaving}
          onClose={handleCloseReceiptConfirmation}
          onConfirm={handleConfirmRegisterReceipt}
        />
      )}

      <CustomerModal
        open={receiptConfirmOpen && Boolean(selectedRow) && !hasChange}
        onClose={handleCloseReceiptConfirmation}
        title="Confirmar quitação"
        size="sm"
        subtitle={
          principalRemainingAfterPayment > 0
              ? "O valor pago é menor que o saldo principal e vai gerar saldo restante."
              : "Confirme a quitação da conta a receber."
        }
      >
        {selectedRow ? (
          <div className="space-y-5">
            <div className="rounded-lg border border-outline-variant/35 bg-surface-lowest p-4">
              <p className="text-sm text-primary">
                {principalRemainingAfterPayment > 0
                    ? `O pagamento de ${formatCurrency(settledAmount)} deixará saldo restante de ${formatCurrency(principalRemainingAfterPayment)}. Deseja continuar?`
                    : `O pagamento de ${formatCurrency(settledAmount)} quitará a conta selecionada. Deseja continuar?`}
              </p>
            </div>
            <div className="flex gap-2">
              <Button
                variant="primary"
                size="sm"
                onClick={() => handleConfirmRegisterReceipt()}
                disabled={
                  !receiptPaymentTypeId ||
                  settledAmount <= 0 || receiptSaving
                }
              >
                Confirmar
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={handleCloseReceiptConfirmation}
              >
                Cancelar
              </Button>
            </div>
          </div>
        ) : null}
      </CustomerModal>

      <CustomerModal open={receiptHistory !== null} title="Recebimentos" size="sm" onClose={() => setReceiptHistory(null)}>
        {receiptHistory?.length === 0 && <p>Nenhum recebimento registrado.</p>}
        <ul className="space-y-3">
          {receiptHistory?.map((receipt) => (
            <li key={receipt.id} className="space-y-2 rounded border border-outline-variant/35 p-3">
              <div className="flex justify-between gap-3 text-sm font-semibold text-primary">
                <span>{formatDate(receipt.paidAt)}{receipt.paymentType ? ` · ${receipt.paymentType.name}` : ""}</span>
                <span>{formatCurrency(receipt.amount)}</span>
              </div>
              {receipt.paymentBreakdown && <ReceiptBreakdownDetails breakdown={receipt.paymentBreakdown} />}
            </li>
          ))}
        </ul>
      </CustomerModal>

      <CustomerModal
        open={reverseReceiptModalOpen && Boolean(selectedRow)}
        onClose={() => {
          setReverseReceiptModalOpen(false);
          setReverseReceiptReason("");
          setReverseReceiptId("");
          setReverseReceiptOptions([]);
        }}
        title="Ajustar baixa"
        size="sm"
        subtitle="Selecione qual recebimento deve ser removido do historico. A parcela sera reaberta e o financeiro sera estornado na data de hoje."
      >
        {selectedRow ? (
          <div className="space-y-4">
            <div className="rounded-lg border border-outline-variant/35 bg-surface-lowest p-4 text-sm text-neutral-700">
              <p>Cliente: {getReceivableOriginName(selectedRow)}</p>
              <p>Parcela: {selectedRow.parcela}</p>
              <p>Recebido atual: {formatCurrency(selectedRow.paidAmount)}</p>
              <p>Saldo atual: {formatCurrency(selectedRow.openAmount)}</p>
            </div>

            <div>
              <label className="mb-2 block text-sm font-semibold text-primary">
                Recebimento a reverter
              </label>
              <select
                value={reverseReceiptId}
                onChange={(e) => setReverseReceiptId(e.target.value)}
                className="h-11 w-full rounded border border-outline-variant/60 bg-white px-3 text-[15px] text-primary"
              >
                <option value="">Selecione...</option>
                {reverseReceiptOptions.map((receipt) => (
                  <option key={receipt.id} value={receipt.id}>
                    {`${formatDate(receipt.paidAt)} - ${formatCurrency(receipt.amount)} - ${
                      receipt.paymentType?.name || "Forma nao identificada"
                    }${receipt.referenceCode ? ` - Ref. ${receipt.referenceCode}` : ""}`}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-2 block text-sm font-semibold text-primary">
                Motivo do ajuste
              </label>
              <textarea
                value={reverseReceiptReason}
                onChange={(e) => setReverseReceiptReason(e.target.value)}
                rows={4}
                className="w-full rounded border border-outline-variant/60 bg-white px-3 py-2 text-[15px] text-primary"
                placeholder="Explique o motivo da correcao da baixa."
              />
            </div>

            <div className="flex gap-2">
              <Button
                variant="primary"
                size="sm"
                onClick={handleReverseLatestReceipt}
                disabled={!reverseReceiptReason.trim() || !reverseReceiptId}
              >
                Confirmar ajuste
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setReverseReceiptModalOpen(false);
                  setReverseReceiptReason("");
                  setReverseReceiptId("");
                  setReverseReceiptOptions([]);
                }}
              >
                Cancelar
              </Button>
            </div>
          </div>
        ) : null}
      </CustomerModal>

      <GlobalMutationLoadingOverlay open={deletionPreviewLoading} />
      <CustomerModal
        open={deleteConfirmOpen && !deletionPreview && Boolean(selectedRow)}
        onClose={() => { if (!deletionBusy) setDeleteConfirmOpen(false); }}
        title="Motivo da exclusão"
        size="sm"
        subtitle="Confirme a exclusão da conta a receber selecionada."
      >
        {selectedRow ? (
          <div className="space-y-5">
            <div className="rounded-lg border border-outline-variant/35 bg-surface-lowest p-4">
              <p className="text-sm text-primary">
                Deseja realmente excluir a conta a receber de{" "}
                {getReceivableOriginName(selectedRow)} com parcela{" "}
                {selectedRow.parcela}?
              </p>
            </div>
            <div>
              <label htmlFor="delete-receivable-reason" className="mb-1 block text-sm font-medium text-primary">
                Motivo da exclusão (obrigatório)
              </label>
              <textarea
                id="delete-receivable-reason"
                required
                disabled={deletionBusy}
                value={deleteReason}
                onChange={(event) => setDeleteReason(event.target.value)}
                placeholder="Informe por que esta conta será excluída."
                className="min-h-24 w-full rounded-lg border border-outline-variant/60 bg-white px-3 py-2 text-[15px] text-primary"
              />
            </div>
            <div className="flex gap-2">
              <Button
                variant="primary"
                size="sm"
                onClick={handlePreviewDeletion}
                disabled={!deleteReason.trim() || deletionBusy}
              >
                Continuar
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setDeleteConfirmOpen(false)}
                disabled={deletionBusy}
              >
                Cancelar
              </Button>
            </div>
          </div>
        ) : null}
      </CustomerModal>

      <CustomerModal
        open={deleteConfirmOpen && Boolean(deletionPreview) && Boolean(selectedRow)}
        onClose={() => { if (!deletionBusy) setDeletionPreview(null); }}
        title="Confirmar exclusão"
        size="sm"
      >
        {deletionPreview && selectedRow ? (
          <div className="space-y-5">
            <p className="text-sm text-primary">Tem certeza? Os recebimentos serão preservados. Apenas o saldo desta parcela será abatido, e o registro ficará no histórico como excluído.</p>
            <div className="flex gap-2">
              <Button variant="danger" size="sm" onClick={handleConfirmDeleteReceivable} disabled={deletionBusy}>
                Confirmar exclusão
              </Button>
              <Button variant="secondary" size="sm" onClick={() => setDeletionPreview(null)} disabled={deletionBusy}>
                Voltar
              </Button>
            </div>
          </div>
        ) : null}
      </CustomerModal>

      <CustomerModal
        open={openCashModalOpen}
        onClose={() => setOpenCashModalOpen(false)}
        title="Abrir Caixa"
        subtitle="Confirme a abertura do caixa usando o saldo esperado."
      >
        <div className="space-y-4">
          <div className="rounded-lg border border-outline-variant/35 bg-surface-lowest p-4 text-sm text-neutral-700">
            <p>
              O caixa sera aberto automaticamente com o saldo esperado da ultima
              sessao fechada.
            </p>
          </div>

          <div>
            <label className="mb-1 block text-sm font-medium text-primary">
              Observacoes
            </label>
            <textarea
              value={cashSessionNotes}
              onChange={(e) => setCashSessionNotes(e.target.value)}
              className="min-h-24 w-full rounded-lg border border-outline-variant/60 bg-white px-3 py-2 text-[15px] text-primary"
            />
          </div>

          <div className="flex gap-2">
            <Button
              type="button"
              onClick={handleOpenCashSession}
              isLoading={cashSessionLoading}
            >
              Confirmar abertura
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setOpenCashModalOpen(false)}
            >
              Voltar
            </Button>
          </div>
        </div>
      </CustomerModal>

      <CustomerModal
        open={rolloverCashModalOpen}
        onClose={() => setRolloverCashModalOpen(false)}
        title="Encerrar e abrir caixa"
        subtitle={
          cashSessionStatus?.currentSession
            ? `Existe um caixa pendente aberto em ${formatDate(
                cashSessionStatus.currentSession.openedAt,
              )}.`
            : "Feche o caixa da loja para continuar."
        }
      >
        <div className="space-y-4">
          {cashSessionStatus?.currentSession ? (
            <div className="rounded-lg border border-outline-variant/35 bg-surface-lowest p-4 text-sm text-neutral-700">
              <p>
                Data do lançamento: {currentCashLaunchDateLabel} é maior que a
                data do último lançamento: {previousCashLaunchDateLabel}.
              </p>
              <p className="mt-3">
                Confirma encerramento do(s) caixa\banco(s) anteriores ao dia{" "}
                {currentCashLaunchDateLabel}?
              </p>
            </div>
          ) : null}

          <div className="flex gap-2">
            <Button
              type="button"
              onClick={handleRolloverCashSession}
              isLoading={cashSessionLoading}
            >
              Confirmar
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setRolloverCashModalOpen(false)}
            >
              Voltar
            </Button>
          </div>
        </div>
      </CustomerModal>

      <NoticeToast
        open={toast.open}
        tone={toast.tone}
        title={toast.title}
        message={toast.message}
        onClose={() => setToast(EMPTY_TOAST)}
      />
    </div>
  );
}
