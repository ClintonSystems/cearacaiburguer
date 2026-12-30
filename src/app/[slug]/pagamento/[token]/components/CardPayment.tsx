"use client";

import {
  CardPayment as MercadoPagoCardPayment,
  initMercadoPago,
} from "@mercadopago/sdk-react";
import {
  CheckCircle2,
  CreditCard,
  Loader2,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { isValidCardInstallments,MAX_CARD_INSTALLMENTS } from "@/lib/card-installments";

interface Props {
  isSplit: boolean;
  publicKey: string | null;
  slug: string;
  token: string;
  trackingUrl: string;
}

interface Payment {
  id: string;
  status: string;
  amountInCents: number;
  currency: string;
  approvedAt: string | null;
}

interface PaymentState {
  orderStatus: string;
  amountInCents: number;
  canStartPayment: boolean;
  payment: Payment | null;
}

interface BrickFormData {
  token?: string;
  payment_method_id?: string;
  payment_type_id?: string;
  installments?: number;
  transaction_amount?: number;
  issuer_id?: string | number;
  payer?: {
    email?: string;
    identification?: {
      type?: string;
      number?: string;
    };
  };
}

let sdkInitializedKey: string | null = null;

export default function CardPayment({
  isSplit,
  publicKey,
  slug,
  token,
  trackingUrl,
}: Props) {
  const router = useRouter();
  const submitLock = useRef(false);
  const queryLock = useRef(false);

  const [state, setState] =
    useState<PaymentState | null>(null);

  const [checking, setChecking] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [sdkReadyKey, setSdkReadyKey] =
    useState<string | null>(null);

  const [fallbackDocument, setFallbackDocument] = useState("");
  const [needsDocument, setNeedsDocument] = useState(false);
  const [error, setError] = useState("");
  const [queryError, setQueryError] = useState("");
  const [submissionAttempted, setSubmissionAttempted] =
    useState(false);

  const payment = state?.payment ?? null;

  const orderStatus = state?.orderStatus;

  const terminalOrder =
    orderStatus === "CANCELED" ||
    orderStatus === "PAYMENT_FAILED" ||
    orderStatus === "REFUND_PENDING";

  useEffect(() => {
    if (terminalOrder) {
      router.refresh();
    }
  }, [router, terminalOrder, orderStatus]);

  const approved =
    payment?.status === "APPROVED";

  const canStart =
    state?.canStartPayment === true &&
    !payment &&
    !queryError &&
    !submissionAttempted;

  const loadPayment = useCallback(async () => {
    if (
      queryLock.current ||
      submitLock.current
    ) {
      return;
    }

    queryLock.current = true;
    setChecking(true);

    try {
      const params = new URLSearchParams({
        slug,
        token,
      });

      const response = await fetch(
        `/api/pagamentos/cartao?${params.toString()}`,
        {
          cache: "no-store",
          signal: AbortSignal.timeout(10000),
          referrerPolicy: "no-referrer",
        },
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(
          data.error ||
          "Não foi possível consultar o pagamento.",
        );
      }

      setState(data);
      setQueryError("");
    } catch (err) {
      setQueryError(
        err instanceof Error
          ? err.message
          : "Falha ao consultar pagamento.",
      );
    } finally {
      queryLock.current = false;
      setChecking(false);
    }
  }, [slug, token]);

  useEffect(() => {
    void loadPayment();
  }, [loadPayment]);

  useEffect(() => {
    if (!canStart) return;

    if (!publicKey) {
      setError(
        "Serviço de cartão indisponível.",
      );
      return;
    }

    try {
      if (
        sdkInitializedKey &&
        sdkInitializedKey !== publicKey
      ) {
        window.location.reload();
        return;
      }

      if (!sdkInitializedKey) {
        initMercadoPago(publicKey, {
          locale: "pt-BR",
        });

        sdkInitializedKey = publicKey;
      }

      setSdkReadyKey(publicKey);
    } catch {
      setError(
        "Não foi possível carregar o formulário.",
      );
    }
  }, [canStart, publicKey]);

  useEffect(() => {
    if (
      approved ||
      state?.orderStatus !== "PENDING" ||
      (!payment && !submissionAttempted)
    ) {
      return;
    }

    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void loadPayment();
      }
    }, 5000);

    return () => window.clearInterval(interval);
  }, [
    approved,
    payment,
    submissionAttempted,
    state?.orderStatus,
    loadPayment,
  ]);

  const initialization = useMemo(
    () => ({
      amount: (state?.amountInCents ?? 0) / 100,
    }),
    [state?.amountInCents],
  );

  const customization = useMemo(
    () => ({
      paymentMethods: {
        minInstallments: 1,
        maxInstallments: MAX_CARD_INSTALLMENTS,
        types: { included: ["credit_card", "debit_card"] as ("credit_card" | "debit_card")[] },
      },
    }),
    [],
  );

  const handleSubmit = useCallback(
    async (formData: BrickFormData) => {
      if (
        submitLock.current ||
        queryLock.current ||
        !canStart
      ) {
        throw new Error(
          "Pagamento indisponível.",
        );
      }

      const paymentType =
        formData.payment_type_id;

      if (
        !formData.token ||
        !formData.payment_method_id ||
        !formData.payer?.email ||
        !isValidCardInstallments(
          paymentType,
          formData.installments,
        ) ||
        (
          paymentType !== "credit_card" &&
          paymentType !== "debit_card"
        ) ||
        typeof formData.transaction_amount !== "number" ||
        Math.round(
          formData.transaction_amount * 100,
        ) !== state?.amountInCents
      ) {
        setError(
          "Dados do pagamento inválidos ou incompletos.",
        );

        throw new Error(
          "Dados do pagamento inválidos.",
        );
      }

      const brickType =
        formData.payer?.identification?.type;

      const brickNumber = String(
        formData.payer?.identification?.number ?? "",
      ).replace(/\D/g, "");

      const fallback = fallbackDocument.replace(/\D/g, "");

      const identification =
        (
          (brickType === "CPF" && brickNumber.length === 11) ||
          (brickType === "CNPJ" && brickNumber.length === 14)
        )
          ? { type: brickType, number: brickNumber }
          : fallback.length === 11 || fallback.length === 14
            ? {
                type: fallback.length === 11 ? "CPF" : "CNPJ",
                number: fallback,
              }
            : null;

      if (isSplit && !identification) {
        setNeedsDocument(true);
        setError("Informe o CPF ou CNPJ do pagador.");
        throw new Error("Documento necessario.");
      }

      submitLock.current = true;
      setSubmitting(true);
      setError("");

      try {
        const response = await fetch(
          "/api/pagamentos/cartao",
          {
            method: "POST",

            headers: {
              "Content-Type": "application/json",
            },

            body: JSON.stringify({
              slug,
              token,
              payerEmail: formData.payer.email,
              cardToken: formData.token,
              paymentMethodId:
                formData.payment_method_id,
              paymentType,
              installments: formData.installments,
              ...(isSplit
                ? {
                    identification,
                    issuerId: formData.issuer_id,
                  }
                : {}),
            }),

            signal: AbortSignal.timeout(30000),
            referrerPolicy: "no-referrer",
          },
        );

        const data = await response.json();

        if (!response.ok) {
          throw new Error(
            data.error ||
            "Não foi possível confirmar a operação.",
          );
        }

        setState((previous) =>
          previous
            ? {
                ...previous,
                canStartPayment: false,
                payment: data.payment,
              }
            : previous,
        );
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : "Pagamento em verificação.",
        );

        throw new Error(
          "Consulte a situação do pagamento.",
        );
      } finally {
        setSubmissionAttempted(true);
        submitLock.current = false;
        setSubmitting(false);

        await loadPayment();
      }
    },
    [
      canStart,
      slug,
      token,
      state?.amountInCents,
      loadPayment,
      isSplit,
      fallbackDocument,
    ],
  );

  const handleReady = useCallback(() => {
    setError("");
  }, []);

  const handleError = useCallback(() => {
    setError(
      "Não foi possível concluir a operação no formulário de cartão.",
    );
  }, []);

  if (terminalOrder) {
    return (
      <div
        role="status"
        className="rounded-xl border bg-gray-50 p-4 text-center text-sm"
      >
        <p className="font-semibold">
          {orderStatus === "CANCELED"
            ? "Pedido cancelado"
            : orderStatus === "REFUND_PENDING"
              ? "Estorno em verificação"
              : "Pagamento não concluído"}
        </p>

        <p className="mt-2">
          Atualizando a situação do pedido.
          Não realize outro pagamento.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 font-semibold text-gray-800">
        <CreditCard size={22} />
        Pagamento com cartão
      </div>

      {checking && !state && (
        <div className="flex items-center justify-center gap-2 py-6 text-sm text-gray-500">
          <Loader2
            size={20}
            className="animate-spin"
          />

          Consultando pagamento...
        </div>
      )}

      {state && (
        <div className="rounded-xl bg-gray-50 p-4 text-center">
          <p className="text-sm text-gray-500">
            Valor a pagar
          </p>

          <p className="text-2xl font-bold text-gray-900">
            {new Intl.NumberFormat("pt-BR", {
              style: "currency",
              currency: "BRL",
            }).format(
              state.amountInCents / 100,
            )}
          </p>
        </div>
      )}

      {approved && (
        <div
          role="status"
          className="space-y-4 rounded-2xl border border-green-200 bg-green-50 p-5 text-center"
        >
          <CheckCircle2
            size={48}
            className="mx-auto text-green-600"
          />

          <h3 className="text-lg font-bold text-green-800">
            Pagamento aprovado!
          </h3>

          <p className="text-sm text-green-700">
            Seu pagamento foi confirmado.
          </p>

          <a
            href={trackingUrl}
            className="block rounded-xl bg-green-700 px-4 py-3 font-semibold text-white"
          >
            Acompanhar pedido
          </a>
        </div>
      )}

      {canStart && isSplit && needsDocument && (
        <label className="block space-y-2">
          <span className="text-sm font-semibold">
            CPF ou CNPJ do pagador
          </span>
          <input
            type="text"
            inputMode="numeric"
            autoComplete="off"
            maxLength={14}
            value={fallbackDocument}
            onChange={(event) =>
              setFallbackDocument(
                event.target.value.replace(/\D/g, "").slice(0, 14),
              )
            }
            className="w-full rounded-xl border border-gray-200 px-4 py-3 text-sm"
          />
        </label>
      )}

      {canStart && publicKey && sdkReadyKey === publicKey && (
        <div className="rounded-xl border border-gray-200 bg-white p-3">
          <MercadoPagoCardPayment
            initialization={initialization}
            customization={customization}
            onSubmit={(formData, additionalData) => {
              const paymentType = additionalData?.paymentTypeId;
              if (paymentType !== "credit_card" && paymentType !== "debit_card") {
                return Promise.reject(new Error("Tipo de cartão indisponível."));
              }
              return handleSubmit({...formData, payment_type_id: paymentType});
            }}
            onReady={handleReady}
            onError={handleError}
          />
        </div>
      )}

      {submitting && (
        <div
          role="status"
          className="flex items-center justify-center gap-2 rounded-xl bg-blue-50 p-4 text-sm text-blue-800"
        >
          <Loader2
            size={18}
            className="animate-spin"
          />

          Processando pagamento...
        </div>
      )}

      {!approved &&
        (payment || submissionAttempted) && (
          <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
            <p className="font-semibold">
              Pagamento em verificação
            </p>

            <p>
              Aguarde a confirmação antes de
              realizar outro pagamento.
              Não enviaremos uma nova cobrança
              automaticamente.
            </p>
          </div>
        )}

      {state &&
        !payment &&
        !canStart &&
        !submissionAttempted &&
        !queryError && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
            Pagamento com cartão indisponível
            neste momento.
          </div>
        )}

      {(error || queryError) && (
        <p
          role="alert"
          className="rounded-xl bg-red-50 p-3 text-sm text-red-700"
        >
          {queryError || error}
        </p>
      )}

      {!approved && (
        <button
          type="button"
          onClick={() => void loadPayment()}
          disabled={checking || submitting}
          className="flex w-full items-center justify-center gap-2 rounded-xl border border-gray-200 px-4 py-3 text-sm font-semibold text-gray-700 disabled:opacity-50"
        >
          <RefreshCw
            size={16}
            className={checking ? "animate-spin" : ""}
          />

          {checking
            ? "Consultando..."
            : "Consultar pagamento"}
        </button>
      )}

      <div className="flex items-center justify-center gap-2 text-xs text-gray-500">
        <ShieldCheck size={16} />

        Pagamento processado pelo Mercado Pago
      </div>
    </div>
  );
}
