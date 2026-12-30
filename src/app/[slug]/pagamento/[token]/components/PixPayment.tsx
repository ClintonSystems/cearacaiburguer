"use client";

import {
  CheckCircle2,
  Clock,
  Copy,
  Loader2,
  QrCode,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { useRouter } from "next/navigation";
import {
  type FormEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

interface Props {
  isSplit: boolean;
  slug: string;
  token: string;
  trackingUrl: string;
}

interface Payment {
  id: string;
  status: string;
  amountInCents: number;
  currency: string;
  pixQrCode: string | null;
  pixQrCodeBase64: string | null;
  expiresAt: string | null;
}

interface PaymentState {
  orderStatus: string;
  canStartPayment: boolean;
  payment: Payment | null;
}

function currency(cents: number) {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(cents / 100);
}

function formatCountdown(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const remaining = seconds % 60;

  return (
    String(minutes).padStart(2, "0") +
    ":" +
    String(remaining).padStart(2, "0")
  );
}

export default function PixPayment({
  isSplit,
  slug,
  token,
  trackingUrl,
}: Props) {
  const router = useRouter();
  const submitLock = useRef(false);
  const queryLock = useRef(false);

  const [state, setState] =
    useState<PaymentState | null>(null);

  const [email, setEmail] = useState("");
  const [documentNumber, setDocumentNumber] = useState("");
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState("");
  const [queryError, setQueryError] = useState("");
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(0);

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

  const remainingSeconds = payment?.expiresAt
    ? Math.max(
        0,
        Math.ceil(
          (new Date(payment.expiresAt).getTime() - now) / 1000,
        ),
      )
    : 0;

  const isApproved =
    payment?.status === "APPROVED";

  const hasActivePix =
    state?.orderStatus === "PENDING" &&
    payment?.status === "PENDING" &&
    Boolean(payment.pixQrCode) &&
    now > 0 &&
    remainingSeconds > 0;

  const canStart =
    state?.canStartPayment === true &&
    !payment &&
    !queryError;

  const loadPayment = useCallback(async () => {
    if (queryLock.current || submitLock.current) return;

    queryLock.current = true;
    setChecking(true);

    try {
      const params = new URLSearchParams({
        slug,
        token,
      });

      const response = await fetch(
        `/api/pagamentos/pix?${params.toString()}`,
        {
          cache: "no-store",
          signal: AbortSignal.timeout(10000),
          referrerPolicy: "no-referrer",
        },
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(
          data.error || "Não foi possível consultar o pagamento.",
        );
      }

      setState(data);
      setQueryError("");
      setNow(Date.now());
    } catch (err) {
      setQueryError(
        err instanceof Error
          ? err.message
          : "Não foi possível consultar o pagamento.",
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
    const interval = window.setInterval(() => {
      setNow(Date.now());
    }, 1000);

    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    if (
      !payment ||
      isApproved ||
      state?.orderStatus !== "PENDING"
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
    payment?.id,
    payment,
    isApproved,
    state?.orderStatus,
    loadPayment,
  ]);

  async function handleSubmit(
    event: FormEvent<HTMLFormElement>,
  ) {
    event.preventDefault();

    if (
      submitLock.current ||
      queryLock.current ||
      !canStart
    ) {
      return;
    }

    const payerEmail = email.trim();

    if (
      payerEmail.length > 128 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payerEmail)
    ) {
      setError("Informe um e-mail válido.");
      return;
    }

    const digits = documentNumber.replace(/\D/g, "");

    if (
      isSplit &&
      digits.length !== 11 &&
      digits.length !== 14
    ) {
      setError("Informe o CPF ou CNPJ do pagador.");
      return;
    }

    submitLock.current = true;
    setLoading(true);
    setError("");
    setCopied(false);

    try {
      const response = await fetch(
        "/api/pagamentos/pix",
        {
          method: "POST",

          headers: {
            "Content-Type": "application/json",
          },

          body: JSON.stringify({
            slug,
            token,
            payerEmail,
            ...(isSplit
              ? {
                  identification: {
                    type: digits.length === 11 ? "CPF" : "CNPJ",
                    number: digits,
                  },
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
          data.error || "Não foi possível gerar o Pix.",
        );
      }

      setState({
        orderStatus: "PENDING",
        canStartPayment: false,
        payment: data.payment,
      });

      setEmail("");
      setDocumentNumber("");
      setNow(Date.now());
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Não foi possível confirmar a geração do Pix.",
      );
    } finally {
      submitLock.current = false;
      setLoading(false);

      // Consultar o banco antes de permitir
      // qualquer nova tentativa.

      await loadPayment();
    }
  }

  async function copyPix() {
    if (!hasActivePix || !payment?.pixQrCode) return;

    try {
      await navigator.clipboard.writeText(
        payment.pixQrCode,
      );

      setCopied(true);
    } catch {
      setError(
        "Não foi possível copiar automaticamente. Selecione e copie o código Pix.",
      );
    }
  }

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
      {checking && !state && (
        <div className="flex items-center justify-center gap-2 py-6 text-sm text-gray-500">
          <Loader2 size={20} className="animate-spin" />
          Consultando pagamento...
        </div>
      )}

      {isApproved && (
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
            Acompanhe a situação do pedido.
          </p>

          <a
            href={trackingUrl}
            className="block rounded-xl bg-green-700 px-4 py-3 font-semibold text-white"
          >
            Acompanhar pedido
          </a>
        </div>
      )}

      {canStart && !isApproved && (
        <form
          onSubmit={handleSubmit}
          className="space-y-4"
        >
          <label className="block space-y-2">
            <span className="text-sm font-semibold">
              Seu e-mail
            </span>

            <input
              type="email"
              autoComplete="email"
              value={email}
              onChange={(event) =>
                setEmail(event.target.value)
              }
              required
              maxLength={128}
              disabled={loading}
              placeholder="seuemail@exemplo.com"
              className="w-full rounded-xl border border-gray-200 px-4 py-3 text-sm outline-none focus:border-green-600"
            />

            <span className="text-xs text-gray-500">
              Necessário para processar seu pagamento.
            </span>
          </label>

          {isSplit && (
            <label className="block space-y-2">
              <span className="text-sm font-semibold">
                CPF ou CNPJ do pagador
              </span>

              <input
                type="text"
                inputMode="numeric"
                autoComplete="off"
                value={documentNumber}
                onChange={(event) =>
                  setDocumentNumber(
                    event.target.value.replace(/\D/g, "").slice(0, 14),
                  )
                }
                required
                maxLength={14}
                disabled={loading}
                placeholder="Somente numeros"
                className="w-full rounded-xl border border-gray-200 px-4 py-3 text-sm outline-none focus:border-green-600"
              />
            </label>
          )}

          <button
            type="submit"
            disabled={loading || checking}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-green-700 px-4 py-4 font-bold text-white hover:bg-green-800 disabled:opacity-50"
          >
            {loading ? (
              <Loader2
                size={20}
                className="animate-spin"
              />
            ) : (
              <QrCode size={20} />
            )}

            {loading ? "Gerando Pix..." : "Gerar Pix"}
          </button>
        </form>
      )}

      {hasActivePix && payment && (
        <div className="space-y-5 rounded-2xl border border-green-200 bg-green-50 p-5">
          <div className="space-y-1 text-center">
            <p className="text-sm text-green-700">
              Valor a pagar
            </p>

            <p className="text-3xl font-bold text-green-800">
              {currency(payment.amountInCents)}
            </p>
          </div>

          <div className="flex items-center justify-center gap-2 text-sm font-semibold text-amber-700">
            <Clock size={18} />

            Expira em {formatCountdown(remainingSeconds)}
          </div>

          {payment.pixQrCodeBase64 && (
            <div className="mx-auto w-fit rounded-xl bg-white p-4">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={`data:image/png;base64,${payment.pixQrCodeBase64}`}
                alt="QR Code para pagamento Pix"
                width={220}
                height={220}
                className="h-auto max-w-full"
              />
            </div>
          )}

          <p className="text-center text-sm text-gray-600">
            Abra o aplicativo do seu banco e escaneie
            o QR Code ou utilize o Pix copia e cola.
          </p>

          <label className="block space-y-2">
            <span className="text-sm font-semibold">
              Pix copia e cola
            </span>

            <textarea
              readOnly
              value={payment.pixQrCode || ""}
              onFocus={(event) =>
                event.target.select()
              }
              rows={3}
              className="w-full resize-none break-all rounded-xl border border-green-200 bg-white p-3 font-mono text-xs text-gray-600"
            />
          </label>

          <button
            type="button"
            onClick={copyPix}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-green-700 px-4 py-3 font-bold text-white"
          >
            {copied ? (
              <CheckCircle2 size={18} />
            ) : (
              <Copy size={18} />
            )}

            {copied ? "Código copiado!" : "Copiar código Pix"}
          </button>

          <div className="flex items-center justify-center gap-2 text-sm text-green-700">
            <Loader2
              size={16}
              className="animate-spin"
            />

            Aguardando confirmação do pagamento...
          </div>
        </div>
      )}

      {state &&
        !payment &&
        !canStart &&
        !queryError && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
            O pagamento Pix transparente está
            indisponível neste momento.
          </div>
        )}

      {payment &&
        !isApproved &&
        !hasActivePix && (
          <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
            <p className="font-semibold">
              {payment.expiresAt &&
              now > 0 &&
              remainingSeconds === 0
                ? "Prazo do Pix encerrado"
                : "Pagamento em verificação"}
            </p>

            <p>
              Consulte a situação do pagamento antes
              de realizar outra transferência.
              Uma nova cobrança não será criada
              automaticamente.
            </p>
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

      {!isApproved && (
        <button
          type="button"
          onClick={() => void loadPayment()}
          disabled={checking || loading}
          className="flex w-full items-center justify-center gap-2 rounded-xl border border-gray-200 px-4 py-3 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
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
