import {
  memo,
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  AccountRole,
  address,
  airdropFactory,
  appendTransactionMessageInstruction,
  assertIsTransactionWithBlockhashLifetime,
  createSolanaRpc,
  createSolanaRpcSubscriptions,
  createTransactionMessage,
  devnet,
  getSignatureFromTransaction,
  lamports,
  pipe,
  sendAndConfirmTransactionFactory,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from "@solana/kit";
import {
  type KeyPairSigner,
  createKeyPairSignerFromPrivateKeyBytes,
  setTransactionMessageFeePayerSigner,
} from "@solana/kit";

import {
  DEFAULT_COPROCESSOR_WS_URL,
  DEFAULT_RPC_URL,
  DEFAULT_WS_URL,
  OP_ADD,
  OP_MUL,
  OP_SUB,
  PROGRAM_ID,
  STATUS_FULFILLED,
  STATUS_PENDING,
  decodeConfigAccount,
  decodeResultAccount,
  deriveOpHandle,
  encodeRequestAdd,
  encodeRequestMul,
  encodeRequestSub,
  getConfigPda,
  getResultPda,
  handleFromBase58,
  handleToBase58,
  opToName,
} from "@demo/sdk";

type TimelineEvent =
  | {
      type: "ui.request_sent";
      ts: number;
      handle: string;
      signature: string;
      op: string;
      a: string;
      b: string;
      nonce: string;
    }
  | {
      type: "ui.request_confirmed";
      ts: number;
      handle: string;
      signature: string;
      op: string;
      a: string;
      b: string;
      nonce: string;
    }
  | {
      type: "ui.return_data";
      ts: number;
      signature: string;
      returnHandle: string;
    }
  | { type: "ws.connected"; ts: number }
  | { type: "ws.disconnected"; ts: number }
  | {
      type: "chain.event";
      ts: number;
      slot: number;
      signature: string;
      event: unknown;
    }
  | { type: "coprocessor.seen"; ts: number; handle: string }
  | { type: "coprocessor.compute"; ts: number; handle: string; result: string }
  | {
      type: "coprocessor.fulfill_sent";
      ts: number;
      handle: string;
      signature: string;
    };

type TimelineItem = TimelineEvent & { id: string };

const BURNER_SEED_STORAGE_KEY = "demo.calculator_host.burner_seed_v1";
const LAMPORTS_PER_SOL = 1_000_000_000n;
const SYSTEM_PROGRAM_ADDRESS = address("11111111111111111111111111111111");
const I64_MIN = -(1n << 63n);
const I64_MAX = (1n << 63n) - 1n;
const MIN_WALLET_LAMPORTS_FOR_REQUEST = 10_000_000n; // 0.01 SOL (rent + fees buffer)

const OP_DEFS = {
  ADD: { symbol: "+", code: OP_ADD, encode: encodeRequestAdd },
  SUB: { symbol: "−", code: OP_SUB, encode: encodeRequestSub },
  MUL: { symbol: "×", code: OP_MUL, encode: encodeRequestMul },
} as const;

type CalculatorOp = keyof typeof OP_DEFS;

function formatTime(ts: number) {
  return new Date(ts).toLocaleTimeString();
}

function opSymbol(opName: string): string {
  return (
    (OP_DEFS as Record<string, { symbol: string }>)[opName]?.symbol ?? opName
  );
}

function short(s: string, n = 8) {
  if (s.length <= n * 2 + 3) return s;
  return `${s.slice(0, n)}…${s.slice(-n)}`;
}

function formatLamportsAsSol(lamportsAmount: bigint): string {
  const sign = lamportsAmount < 0n ? "-" : "";
  const abs = lamportsAmount < 0n ? -lamportsAmount : lamportsAmount;
  const whole = abs / LAMPORTS_PER_SOL;
  const frac = abs % LAMPORTS_PER_SOL;
  return `${sign}${whole.toString()}.${frac.toString().padStart(9, "0").slice(0, 4)}`;
}

function parseI64(s: string): bigint | null {
  try {
    const v = BigInt(s);
    if (v < I64_MIN || v > I64_MAX) return null;
    return v;
  } catch {
    return null;
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function loadOrCreateBurnerSeed(): Uint8Array {
  const existing = localStorage.getItem(BURNER_SEED_STORAGE_KEY);
  if (existing) {
    const seed = base64ToBytes(existing);
    if (seed.length === 32) return seed;
  }

  const seed = new Uint8Array(32);
  crypto.getRandomValues(seed);
  localStorage.setItem(BURNER_SEED_STORAGE_KEY, bytesToBase64(seed));
  return seed;
}

export default function App() {
  const rpc = useMemo(() => createSolanaRpc(devnet(DEFAULT_RPC_URL)), []);
  const rpcSubscriptions = useMemo(
    () => createSolanaRpcSubscriptions(devnet(DEFAULT_WS_URL)),
    [],
  );
  const sendAndConfirmTransaction = useMemo(
    () => sendAndConfirmTransactionFactory({ rpc, rpcSubscriptions }),
    [rpc, rpcSubscriptions],
  );
  const airdrop = useMemo(
    () => airdropFactory({ rpc, rpcSubscriptions }),
    [rpc, rpcSubscriptions],
  );

  const programId = useMemo(() => address(PROGRAM_ID), []);

  const [walletSigner, setWalletSigner] = useState<KeyPairSigner | null>(null);
  const [walletLamports, setWalletLamports] = useState<bigint | null>(null);
  const [walletAirdropSig, setWalletAirdropSig] = useState<string | null>(null);
  const [isAirdropping, setIsAirdropping] = useState(false);

  const [configStatus, setConfigStatus] = useState<
    | { ok: false; msg: string }
    | {
        ok: true;
        address: string;
        authority: string;
        coprocessor: string;
        createdSlot: string;
      }
  >({ ok: false, msg: "loading..." });

  const [error, setError] = useState<string | null>(null);
  const [isSending, setIsSending] = useState(false);

  const [calcMode, setCalcMode] = useState<"input" | "result">("input");
  const [display, setDisplay] = useState("0");
  const [lhs, setLhs] = useState<bigint | null>(null);
  const [op, setOp] = useState<CalculatorOp | null>(null);
  const [awaitingRhs, setAwaitingRhs] = useState(false);

  const [lastRequest, setLastRequest] = useState<null | {
    op: CalculatorOp;
    a: string;
    b: string;
    nonce: string;
    handle: string;
  }>(null);

  const [activeHandle, setActiveHandle] = useState<string | null>(null);
  const [requestSig, setRequestSig] = useState<string | null>(null);
  const [resultState, setResultState] = useState<null | {
    status: number;
    result: string;
    requestedSlot: string;
    fulfilledSlot: string;
    requester: string;
    op: string;
    a: string;
    b: string;
    nonce: string;
  }>(null);

  const [timeline, setTimeline] = useState<TimelineItem[]>([]);
  const pushTimeline = useCallback((event: TimelineEvent) => {
    startTransition(() => {
      setTimeline((prev) =>
        [...prev, { ...event, id: crypto.randomUUID() }].slice(-50),
      );
    });
  }, []);

  const timelineRef = useRef<HTMLDivElement | null>(null);
  const timelineAutoScrollRef = useRef(true);

  const onTimelineScroll = useCallback(() => {
    const el = timelineRef.current;
    if (!el) return;
    const thresholdPx = 32;
    timelineAutoScrollRef.current =
      el.scrollHeight - el.scrollTop - el.clientHeight < thresholdPx;
  }, []);

  useEffect(() => {
    const count = timeline.length;
    if (count === 0) return;
    const el = timelineRef.current;
    if (!el) return;
    if (!timelineAutoScrollRef.current) return;
    const raf = requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(raf);
  }, [timeline.length]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const seed = loadOrCreateBurnerSeed();
      const signer = await createKeyPairSignerFromPrivateKeyBytes(seed);
      if (!cancelled) setWalletSigner(signer);
    })().catch((e) => {
      if (cancelled) return;
      setError(`wallet init failed: ${String(e)}`);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const refreshWalletBalance = useCallback(async () => {
    if (!walletSigner) return;
    const { value } = await rpc
      .getBalance(walletSigner.address, { commitment: "confirmed" })
      .send();
    setWalletLamports(value);
  }, [rpc, walletSigner]);

  useEffect(() => {
    void refreshWalletBalance();
  }, [refreshWalletBalance]);

  const resetWallet = useCallback(() => {
    const seed = new Uint8Array(32);
    crypto.getRandomValues(seed);
    localStorage.setItem(BURNER_SEED_STORAGE_KEY, bytesToBase64(seed));
    setWalletSigner(null);
    setWalletLamports(null);
    setWalletAirdropSig(null);
    setError(null);
    void (async () => {
      const signer = await createKeyPairSignerFromPrivateKeyBytes(seed);
      setWalletSigner(signer);
    })();
  }, []);

  const airdropToWallet = useCallback(async () => {
    if (!walletSigner) return;
    try {
      setError(null);
      setIsAirdropping(true);
      const sig = await airdrop({
        commitment: "confirmed",
        recipientAddress: walletSigner.address,
        lamports: lamports(2n * LAMPORTS_PER_SOL),
      });
      setWalletAirdropSig(sig);
      await refreshWalletBalance();
    } catch (e) {
      setError(String(e));
    } finally {
      setIsAirdropping(false);
    }
  }, [airdrop, refreshWalletBalance, walletSigner]);

  useEffect(() => {
    let cancelled = false;
    const abortController = new AbortController();

    (async () => {
      const [configPda] = await getConfigPda(programId);

      const apply = (data: Uint8Array | null) => {
        if (cancelled) return;
        if (!data) {
          setConfigStatus({
            ok: false,
            msg: "Config PDA not found (start the coprocessor backend to auto-init it)",
          });
          return;
        }
        const cfg = decodeConfigAccount(data);
        setConfigStatus({
          ok: true,
          address: configPda,
          authority: cfg.authority,
          coprocessor: cfg.coprocessorPubkey,
          createdSlot: cfg.createdSlot.toString(),
        });
      };

      const { value: info } = await rpc
        .getAccountInfo(configPda, {
          commitment: "confirmed",
          encoding: "base64",
        })
        .send();
      apply(info ? base64ToBytes(info.data[0]) : null);

      const notifications = await rpcSubscriptions
        .accountNotifications(configPda, {
          commitment: "confirmed",
          encoding: "base64",
        })
        .subscribe({ abortSignal: abortController.signal });

      for await (const n of notifications) {
        const [dataB64, enc] = n.value.data;
        if (enc !== "base64") continue;
        apply(base64ToBytes(dataB64));
      }
    })().catch((e) => {
      if (cancelled) return;
      setConfigStatus({ ok: false, msg: String(e) });
    });

    return () => {
      cancelled = true;
      abortController.abort();
    };
  }, [programId, rpc, rpcSubscriptions]);

  useEffect(() => {
    if (!activeHandle) return;
    let cancelled = false;
    const abortController = new AbortController();

    (async () => {
      const handleBytes = handleFromBase58(activeHandle);
      const [resultPda] = await getResultPda(programId, handleBytes);

      const { value: info } = await rpc
        .getAccountInfo(resultPda, {
          commitment: "confirmed",
          encoding: "base64",
        })
        .send();
      if (info) {
        const r = decodeResultAccount(base64ToBytes(info.data[0]));
        if (!cancelled) {
          setResultState({
            status: r.status,
            result: r.result.toString(),
            requestedSlot: r.requestedSlot.toString(),
            fulfilledSlot: r.fulfilledSlot.toString(),
            requester: r.requester,
            op: opToName(r.op),
            a: r.a.toString(),
            b: r.b.toString(),
            nonce: r.nonce.toString(),
          });
        }
      }

      const notifications = await rpcSubscriptions
        .accountNotifications(resultPda, {
          commitment: "confirmed",
          encoding: "base64",
        })
        .subscribe({ abortSignal: abortController.signal });

      for await (const n of notifications) {
        if (cancelled) return;
        const [dataB64, enc] = n.value.data;
        if (enc !== "base64") continue;
        const r = decodeResultAccount(base64ToBytes(dataB64));
        setResultState({
          status: r.status,
          result: r.result.toString(),
          requestedSlot: r.requestedSlot.toString(),
          fulfilledSlot: r.fulfilledSlot.toString(),
          requester: r.requester,
          op: opToName(r.op),
          a: r.a.toString(),
          b: r.b.toString(),
          nonce: r.nonce.toString(),
        });
      }
    })().catch((e) => {
      if (cancelled) return;
      setError(String(e));
    });

    return () => {
      cancelled = true;
      abortController.abort();
    };
  }, [activeHandle, programId, rpc, rpcSubscriptions]);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let closed = false;

    const connect = () => {
      if (closed) return;
      ws = new WebSocket(DEFAULT_COPROCESSOR_WS_URL);
      ws.onopen = () => pushTimeline({ type: "ws.connected", ts: Date.now() });
      ws.onclose = () => {
        pushTimeline({ type: "ws.disconnected", ts: Date.now() });
        setTimeout(connect, 750);
      };
      ws.onmessage = (evt) => {
        try {
          const msg = decodeWsMessage(JSON.parse(String(evt.data)));
          if (!msg) return;

          if (msg.type === "chain.event") {
            pushTimeline({
              type: "chain.event",
              ts: msg.ts,
              slot: msg.slot,
              signature: msg.signature,
              event: msg.event,
            });
            return;
          }
          if (msg.type === "coprocessor.seen") {
            pushTimeline({
              type: "coprocessor.seen",
              ts: msg.ts,
              handle: msg.handle,
            });
            return;
          }
          if (msg.type === "coprocessor.compute") {
            pushTimeline({
              type: "coprocessor.compute",
              ts: msg.ts,
              handle: msg.handle,
              result: msg.result,
            });
            return;
          }
          if (msg.type === "coprocessor.fulfill_sent") {
            pushTimeline({
              type: "coprocessor.fulfill_sent",
              ts: msg.ts,
              handle: msg.handle,
              signature: msg.signature,
            });
            return;
          }
        } catch {
          // ignore
        }
      };
    };

    connect();
    return () => {
      closed = true;
      ws?.close();
    };
  }, [pushTimeline]);

  const hasEnoughSol =
    walletLamports !== null &&
    walletLamports >= MIN_WALLET_LAMPORTS_FOR_REQUEST;
  const canSend =
    !!walletSigner &&
    configStatus.ok &&
    op !== null &&
    lhs !== null &&
    !awaitingRhs &&
    hasEnoughSol;

  const clearCalc = useCallback(() => {
    setCalcMode("input");
    setDisplay("0");
    setLhs(null);
    setOp(null);
    setAwaitingRhs(false);
  }, []);

  const inputDigit = useCallback(
    (digit: string) => {
      if (calcMode === "result") {
        setCalcMode("input");
        setLhs(null);
        setOp(null);
        setAwaitingRhs(false);
        setDisplay(digit);
        return;
      }
      if (awaitingRhs) {
        setAwaitingRhs(false);
        setDisplay(digit);
        return;
      }
      setDisplay((prev) => {
        if (prev === "0") return digit;
        if (prev === "-0") return digit === "0" ? "0" : `-${digit}`;
        if (prev.length >= 20) return prev;
        return prev + digit;
      });
    },
    [awaitingRhs, calcMode],
  );

  const backspace = useCallback(() => {
    if (calcMode === "result") {
      clearCalc();
      return;
    }
    if (awaitingRhs) return;
    setDisplay((prev) => {
      if (prev.length <= 1) return "0";
      if (prev.length === 2 && prev.startsWith("-")) return "0";
      return prev.slice(0, -1);
    });
  }, [awaitingRhs, calcMode, clearCalc]);

  const toggleSign = useCallback(() => {
    if (calcMode === "result") {
      clearCalc();
      return;
    }
    if (awaitingRhs) return;
    setDisplay((prev) => {
      if (prev === "0") return "0";
      return prev.startsWith("-") ? prev.slice(1) : `-${prev}`;
    });
  }, [awaitingRhs, calcMode, clearCalc]);

  const selectOp = useCallback(
    (nextOp: CalculatorOp) => {
      if (calcMode === "result") {
        setCalcMode("input");
      }
      const current = parseI64(display);
      if (current === null) {
        setError("a must fit in i64");
        return;
      }
      setLhs(current);
      setOp(nextOp);
      setAwaitingRhs(true);
    },
    [calcMode, display],
  );

  const sendRequest = useCallback(async () => {
    if (!walletSigner) return;
    if (!hasEnoughSol) {
      setError("Need SOL to pay rent/fees. Click “Airdrop 2 SOL” first.");
      return;
    }
    if (!op || lhs === null) {
      setError("Choose an operation (+, −, ×) before sending.");
      return;
    }
    if (awaitingRhs) {
      setError("Enter the second number (b) before sending.");
      return;
    }

    const aBig = lhs;
    if (aBig < I64_MIN || aBig > I64_MAX) {
      setError("a must fit in i64");
      return;
    }
    const bBig = parseI64(display);
    if (bBig === null) {
      setError("b must fit in i64");
      return;
    }

    try {
      setError(null);
      setIsSending(true);

      const nonceBig = BigInt(Date.now());

      const opDef = OP_DEFS[op];
      const derived = deriveOpHandle({
        op: opDef.code,
        a: aBig,
        b: bBig,
        nonce: nonceBig,
        requester: walletSigner.address,
        programId: PROGRAM_ID,
      });
      setLastRequest({
        op,
        a: aBig.toString(),
        b: bBig.toString(),
        nonce: nonceBig.toString(),
        handle: derived.base58,
      });
      // Clear previous request state before switching to "result" mode so we
      // never show a previous fulfilled result while the next request is pending.
      setResultState(null);
      setRequestSig(null);
      setActiveHandle(derived.base58);
      setCalcMode("result");
      setLhs(null);
      setOp(null);
      setAwaitingRhs(false);

      const [configPda] = await getConfigPda(programId);
      const [resultPda] = await getResultPda(programId, derived.bytes);

      const ix = {
        programAddress: programId,
        accounts: [
          { address: configPda, role: AccountRole.READONLY },
          { address: resultPda, role: AccountRole.WRITABLE },
          { address: walletSigner.address, role: AccountRole.WRITABLE_SIGNER },
          { address: SYSTEM_PROGRAM_ADDRESS, role: AccountRole.READONLY },
        ],
        data: opDef.encode({
          a: aBig,
          b: bBig,
          nonce: nonceBig,
          handle: derived.bytes,
        }),
      };

      const { value: latestBlockhash } = await rpc
        .getLatestBlockhash({ commitment: "confirmed" })
        .send();
      const txMessage = pipe(
        createTransactionMessage({ version: 0 }),
        (m) => setTransactionMessageFeePayerSigner(walletSigner, m),
        (m) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, m),
        (m) => appendTransactionMessageInstruction(ix, m),
      );
      const signedTx = await signTransactionMessageWithSigners(txMessage);
      assertIsTransactionWithBlockhashLifetime(signedTx);
      const sig = getSignatureFromTransaction(signedTx);

      setRequestSig(sig);
      pushTimeline({
        type: "ui.request_sent",
        ts: Date.now(),
        handle: derived.base58,
        signature: sig,
        op,
        a: aBig.toString(),
        b: bBig.toString(),
        nonce: nonceBig.toString(),
      });

      await sendAndConfirmTransaction(signedTx, { commitment: "confirmed" });

      pushTimeline({
        type: "ui.request_confirmed",
        ts: Date.now(),
        handle: derived.base58,
        signature: sig,
        op,
        a: aBig.toString(),
        b: bBig.toString(),
        nonce: nonceBig.toString(),
      });

      void (async () => {
        try {
          const txInfo = await rpc
            .getTransaction(sig, {
              commitment: "confirmed",
              encoding: "json",
              maxSupportedTransactionVersion: 0,
            })
            .send();

          const rd = txInfo?.meta?.returnData;
          if (rd?.data?.[0] && rd.data[1] === "base64") {
            const bytes = base64ToBytes(rd.data[0]);
            if (bytes.length === 32) {
              pushTimeline({
                type: "ui.return_data",
                ts: Date.now(),
                signature: sig,
                returnHandle: handleToBase58(bytes),
              });
            }
          }
        } catch {
          // ignore
        }
      })();
    } catch (e) {
      setError(String(e));
    } finally {
      setIsSending(false);
    }
  }, [
    awaitingRhs,
    display,
    hasEnoughSol,
    lhs,
    op,
    programId,
    pushTimeline,
    rpc,
    sendAndConfirmTransaction,
    walletSigner,
  ]);

  useEffect(() => {
    if (calcMode !== "result") return;
    if (resultState?.status !== STATUS_FULFILLED) return;
    setDisplay(resultState.result);
  }, [calcMode, resultState?.result, resultState?.status]);

  const expressionText = useMemo(() => {
    if (calcMode === "result" && lastRequest) {
      return `${lastRequest.a} ${OP_DEFS[lastRequest.op].symbol} ${lastRequest.b}`;
    }
    if (lhs !== null && op) {
      const rhs = awaitingRhs ? "…" : display;
      return `${lhs.toString()} ${OP_DEFS[op].symbol} ${rhs}`;
    }
    return "";
  }, [awaitingRhs, calcMode, display, lhs, lastRequest, op]);

  const displayText = useMemo(() => {
    if (calcMode === "result" && activeHandle) {
      if (resultState?.status === STATUS_FULFILLED) return resultState.result;
      return "…";
    }
    return display;
  }, [
    activeHandle,
    calcMode,
    display,
    resultState?.result,
    resultState?.status,
  ]);

  const pipelineSteps = useMemo(() => {
    const empty = [
      { label: "1. Request tx", done: false, value: "—" },
      { label: "2. Log: OpRequested", done: false, value: "—" },
      { label: "3. Coprocessor fulfill", done: false, value: "—" },
      { label: "4. Result PDA", done: false, value: "—" },
    ];
    if (!activeHandle) return empty;

    let requestTxSig: string | null = requestSig;
    let requestedSlot: number | null = null;
    let fulfillTxSig: string | null = null;
    let requestedSummary: string | null = null;

    for (const t of timeline) {
      if (t.type === "ui.request_sent" && t.handle === activeHandle) {
        requestTxSig = t.signature;
      }
      if (t.type === "coprocessor.fulfill_sent" && t.handle === activeHandle) {
        fulfillTxSig = t.signature;
      }
      if (t.type === "chain.event") {
        const ev = t.event;
        if (!isRecord(ev)) continue;
        if (ev.handle !== activeHandle) continue;
        if (ev.name === "OpRequested") {
          requestedSlot = t.slot;
          const opStr = typeof ev.op === "string" ? ev.op : "OP";
          const aStr = typeof ev.a === "string" ? ev.a : "?";
          const bStr = typeof ev.b === "string" ? ev.b : "?";
          requestedSummary = `${opStr} ${aStr} ${opSymbol(opStr)} ${bStr}`;
        }
      }
    }

    const isFulfilled = resultState?.status === STATUS_FULFILLED;
    const resultLabel = isFulfilled
      ? `Fulfilled: ${resultState?.result ?? "—"}`
      : "Pending…";

    return [
      {
        label: "1. Request tx",
        done: !!requestTxSig,
        value: requestTxSig ? short(requestTxSig, 12) : "—",
      },
      {
        label: "2. Log: OpRequested",
        done: requestedSlot !== null,
        value:
          requestedSlot !== null
            ? `slot ${requestedSlot}${requestedSummary ? ` · ${requestedSummary}` : ""}`
            : "—",
      },
      {
        label: "3. Coprocessor fulfill",
        done: !!fulfillTxSig,
        value: fulfillTxSig ? short(fulfillTxSig, 12) : "—",
      },
      {
        label: "4. Result PDA",
        done: !!resultState && isFulfilled,
        value: resultState ? resultLabel : "—",
      },
    ];
  }, [activeHandle, requestSig, resultState, timeline]);

  const canSendRef = useRef(canSend);
  const isSendingRef = useRef(isSending);
  const inputDigitRef = useRef(inputDigit);
  const backspaceRef = useRef(backspace);
  const clearCalcRef = useRef(clearCalc);
  const selectOpRef = useRef(selectOp);
  const sendRequestRef = useRef(sendRequest);

  useEffect(() => {
    canSendRef.current = canSend;
  }, [canSend]);

  useEffect(() => {
    isSendingRef.current = isSending;
  }, [isSending]);

  useEffect(() => {
    inputDigitRef.current = inputDigit;
  }, [inputDigit]);

  useEffect(() => {
    backspaceRef.current = backspace;
  }, [backspace]);

  useEffect(() => {
    clearCalcRef.current = clearCalc;
  }, [clearCalc]);

  useEffect(() => {
    selectOpRef.current = selectOp;
  }, [selectOp]);

  useEffect(() => {
    sendRequestRef.current = sendRequest;
  }, [sendRequest]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key >= "0" && e.key <= "9") {
        e.preventDefault();
        inputDigitRef.current(e.key);
        return;
      }
      if (e.key === "Backspace") {
        e.preventDefault();
        backspaceRef.current();
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        clearCalcRef.current();
        return;
      }
      if (e.key === "Enter" || e.key === "=") {
        if (!canSendRef.current || isSendingRef.current) return;
        e.preventDefault();
        void sendRequestRef.current();
        return;
      }
      if (e.key === "+") {
        e.preventDefault();
        selectOpRef.current("ADD");
        return;
      }
      if (e.key === "-") {
        e.preventDefault();
        selectOpRef.current("SUB");
        return;
      }
      if (e.key === "*" || e.key.toLowerCase() === "x") {
        e.preventDefault();
        selectOpRef.current("MUL");
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="container">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="header">
        <div>
          <h1 className="title">Solana symbolic host contract demo</h1>
          <p className="sub">
            request tx → on-chain log event → coprocessor off-chain compute →
            fulfillment tx → on-chain result
          </p>
        </div>
        <div style={{ textAlign: "right" }}>
          <div className="small">Burner wallet (Kit)</div>
          <div className="mono">
            {walletSigner ? short(walletSigner.address, 12) : "loading…"}
          </div>
          <div
            className="row"
            style={{ justifyContent: "flex-end", marginTop: 8 }}
          >
            <button
              className="primary"
              disabled={!walletSigner || isAirdropping}
              onClick={airdropToWallet}
              type="button"
            >
              {isAirdropping ? "Airdropping…" : "Airdrop 2 SOL"}
            </button>
            <button
              className="primary"
              disabled={isAirdropping}
              onClick={resetWallet}
              type="button"
            >
              Reset
            </button>
          </div>
        </div>
      </header>

      <main className="grid" id="main">
        <div className="panel panel-top">
          <h2>Calculator</h2>
          <div className="panel-scroll">
            <div className="calc">
              <div className="calc-display" aria-label="Calculator display">
                <div className="calc-expression mono" aria-hidden="true">
                  {expressionText || " "}
                </div>
                <div className="calc-value mono" aria-live="polite">
                  {displayText}
                </div>
                <div className="calc-hint small">
                  {activeHandle && calcMode === "result" ? (
                    <span
                      className={`tag ${
                        resultState?.status === STATUS_FULFILLED
                          ? "good"
                          : "warn"
                      }`}
                    >
                      {resultState?.status === STATUS_FULFILLED
                        ? "Fulfilled"
                        : "Pending"}
                    </span>
                  ) : !hasEnoughSol ? (
                    <span>
                      Click <span className="tag warn">Airdrop 2 SOL</span> to
                      fund the burner wallet
                    </span>
                  ) : (
                    "Enter a → pick op (+/−/×) → enter b → press = (sends tx)"
                  )}
                  {isSending ? (
                    <span className="tag warn">sending…</span>
                  ) : null}
                </div>
              </div>

              <fieldset className="calc-grid">
                <legend className="sr-only">Calculator keys</legend>
                <button className="calc-btn" onClick={clearCalc} type="button">
                  AC
                </button>
                <button
                  className="calc-btn"
                  onClick={backspace}
                  type="button"
                  aria-label="Backspace"
                >
                  ⌫
                </button>
                <button
                  className="calc-btn"
                  onClick={toggleSign}
                  type="button"
                  aria-label="Toggle sign"
                >
                  ±
                </button>
                <button
                  className={`calc-btn op ${op === "MUL" ? "active" : ""}`}
                  onClick={() => selectOp("MUL")}
                  type="button"
                  aria-label="Multiply"
                >
                  ×
                </button>

                <button
                  className="calc-btn"
                  onClick={() => inputDigit("7")}
                  type="button"
                >
                  7
                </button>
                <button
                  className="calc-btn"
                  onClick={() => inputDigit("8")}
                  type="button"
                >
                  8
                </button>
                <button
                  className="calc-btn"
                  onClick={() => inputDigit("9")}
                  type="button"
                >
                  9
                </button>
                <button
                  className={`calc-btn op ${op === "SUB" ? "active" : ""}`}
                  onClick={() => selectOp("SUB")}
                  type="button"
                  aria-label="Subtract"
                >
                  −
                </button>

                <button
                  className="calc-btn"
                  onClick={() => inputDigit("4")}
                  type="button"
                >
                  4
                </button>
                <button
                  className="calc-btn"
                  onClick={() => inputDigit("5")}
                  type="button"
                >
                  5
                </button>
                <button
                  className="calc-btn"
                  onClick={() => inputDigit("6")}
                  type="button"
                >
                  6
                </button>
                <button
                  className={`calc-btn op ${op === "ADD" ? "active" : ""}`}
                  onClick={() => selectOp("ADD")}
                  type="button"
                  aria-label="Add"
                >
                  +
                </button>

                <button
                  className="calc-btn"
                  onClick={() => inputDigit("1")}
                  type="button"
                >
                  1
                </button>
                <button
                  className="calc-btn"
                  onClick={() => inputDigit("2")}
                  type="button"
                >
                  2
                </button>
                <button
                  className="calc-btn"
                  onClick={() => inputDigit("3")}
                  type="button"
                >
                  3
                </button>
                <button
                  className="calc-btn equal"
                  disabled={!canSend || isSending}
                  onClick={sendRequest}
                  type="button"
                  aria-label="Equals (send request transaction)"
                >
                  =
                </button>

                <button
                  className="calc-btn zero"
                  onClick={() => inputDigit("0")}
                  type="button"
                >
                  0
                </button>
              </fieldset>
            </div>

            <div className="kv">
              <div className="k">Program</div>
              <div className="mono">{short(programId, 12)}</div>

              <div className="k">Wallet</div>
              <div className="mono">
                {walletSigner ? short(walletSigner.address, 12) : "—"}
              </div>

              <div className="k">Balance</div>
              <div className="mono">
                {walletLamports !== null
                  ? `${formatLamportsAsSol(walletLamports)} SOL`
                  : "—"}
              </div>

              <div className="k">Airdrop tx</div>
              <div className="mono">{walletAirdropSig ?? "—"}</div>

              <div className="k">Last request</div>
              <div className="mono">
                {lastRequest
                  ? `${lastRequest.a} ${OP_DEFS[lastRequest.op].symbol} ${lastRequest.b}`
                  : "—"}
              </div>

              <div className="k">Handle</div>
              <div className="mono">{activeHandle ?? "—"}</div>

              <div className="k">Request tx</div>
              <div className="mono">{requestSig ?? "—"}</div>

              <div className="k">Config</div>
              <div className="mono">
                {configStatus.ok
                  ? short(configStatus.address, 12)
                  : configStatus.msg}
              </div>
            </div>
          </div>

          <div className="panel-footer" aria-live="polite">
            {error ? (
              <div className="footer-row">
                <span className="tag bad">Error</span>
                <span className="footer-text" title={error}>
                  {error}
                </span>
              </div>
            ) : (
              <div className="footer-row" aria-hidden="true" />
            )}
          </div>
        </div>

        <div className="panel panel-top">
          <h2>Event stream</h2>
          <div className="pipeline">
            <div className="pipeline-step">
              <span
                className={`pipeline-dot ${activeHandle ? "warn" : "idle"}`}
                aria-hidden="true"
              />
              <div className="pipeline-text">
                <div className="pipeline-label">Active handle</div>
                <div className="pipeline-value mono">
                  {activeHandle ? short(activeHandle, 12) : "—"}
                </div>
              </div>
            </div>

            {pipelineSteps.map((s) => (
              <div className="pipeline-step" key={s.label}>
                <span
                  className={`pipeline-dot ${
                    s.done ? "good" : activeHandle ? "warn" : "idle"
                  }`}
                  aria-hidden="true"
                />
                <div className="pipeline-text">
                  <div className="pipeline-label">{s.label}</div>
                  <div className="pipeline-value mono">{s.value}</div>
                </div>
              </div>
            ))}
          </div>

          <div
            className="timeline"
            ref={timelineRef}
            onScroll={onTimelineScroll}
          >
            {timeline.length === 0 ? (
              <div className="small">Waiting for activity…</div>
            ) : null}
            {timeline.map((t) => (
              <TimelineRow key={t.id} item={t} />
            ))}
          </div>
        </div>

        <div className="panel" style={{ gridColumn: "1 / -1" }}>
          <h2>State / Result</h2>
          <div className="kv">
            <div className="k">Active handle</div>
            <div className="mono">{activeHandle ?? "—"}</div>

            <div className="k">Requester</div>
            <div className="mono">{resultState?.requester ?? "—"}</div>

            <div className="k">Operation</div>
            <div className="mono">
              {resultState
                ? `${resultState.op} a=${resultState.a} b=${resultState.b}`
                : "—"}
            </div>

            <div className="k">Status</div>
            <div className="mono">
              {resultState
                ? resultState.status === STATUS_PENDING
                  ? "Pending"
                  : resultState.status === STATUS_FULFILLED
                    ? "Fulfilled"
                    : `Unknown(${resultState.status})`
                : "—"}
            </div>

            <div className="k">Result</div>
            <div className="mono">{resultState ? resultState.result : "—"}</div>

            <div className="k">Slots</div>
            <div className="mono">
              {resultState
                ? `requested=${resultState.requestedSlot} fulfilled=${resultState.fulfilledSlot}`
                : "—"}
            </div>
          </div>

          <div className="small" style={{ marginTop: 10 }}>
            Tip: restart the coprocessor backend — it won't re-fulfill
            already-fulfilled handles.
          </div>
        </div>
      </main>
    </div>
  );
}

const TimelineRow = memo(function TimelineRow({
  item,
}: { item: TimelineItem }) {
  const ts = formatTime(item.ts);
  if (item.type === "ws.connected") {
    return (
      <div className="event">
        <div className="meta">
          <span>{ts}</span>
          <span className="tag good">ws connected</span>
        </div>
        <div className="small">Connected to coprocessor stream</div>
      </div>
    );
  }
  if (item.type === "ws.disconnected") {
    return (
      <div className="event">
        <div className="meta">
          <span>{ts}</span>
          <span className="tag bad">ws disconnected</span>
        </div>
        <div className="small">Reconnecting…</div>
      </div>
    );
  }
  if (item.type === "ui.request_sent") {
    const symbol = opSymbol(item.op);
    return (
      <div className="event">
        <div className="meta">
          <span>{ts}</span>
          <span className="tag warn">request tx</span>
        </div>
        <div className="small mono">sig={item.signature}</div>
        <div className="small mono">{`${item.a} ${symbol} ${item.b} (nonce=${item.nonce})`}</div>
        <div className="small mono">handle={item.handle}</div>
      </div>
    );
  }
  if (item.type === "ui.request_confirmed") {
    const symbol = opSymbol(item.op);
    return (
      <div className="event">
        <div className="meta">
          <span>{ts}</span>
          <span className="tag good">request confirmed</span>
        </div>
        <div className="small mono">sig={item.signature}</div>
        <div className="small mono">{`${item.a} ${symbol} ${item.b} (nonce=${item.nonce})`}</div>
        <div className="small mono">handle={item.handle}</div>
      </div>
    );
  }
  if (item.type === "ui.return_data") {
    return (
      <div className="event">
        <div className="meta">
          <span>{ts}</span>
          <span className="tag">return data</span>
        </div>
        <div className="small mono">sig={item.signature}</div>
        <div className="small mono">returnData={item.returnHandle}</div>
      </div>
    );
  }
  if (item.type === "coprocessor.seen") {
    return (
      <div className="event">
        <div className="meta">
          <span>{ts}</span>
          <span className="tag warn">coprocessor</span>
        </div>
        <div className="small mono">seen handle={item.handle}</div>
      </div>
    );
  }
  if (item.type === "coprocessor.compute") {
    return (
      <div className="event">
        <div className="meta">
          <span>{ts}</span>
          <span className="tag warn">compute</span>
        </div>
        <div className="small mono">handle={item.handle}</div>
        <div className="small mono">result={item.result}</div>
      </div>
    );
  }
  if (item.type === "coprocessor.fulfill_sent") {
    return (
      <div className="event">
        <div className="meta">
          <span>{ts}</span>
          <span className="tag good">fulfill tx</span>
        </div>
        <div className="small mono">sig={item.signature}</div>
        <div className="small mono">handle={item.handle}</div>
      </div>
    );
  }
  if (item.type === "chain.event") {
    const ev = item.event;
    const sigShort = short(item.signature, 10);
    let summary = "event";

    if (isRecord(ev) && typeof ev.name === "string") {
      const name = ev.name;
      const handle = typeof ev.handle === "string" ? ev.handle : null;
      if (name === "OpRequested") {
        const op = typeof ev.op === "string" ? ev.op : "OP";
        const a = typeof ev.a === "string" ? ev.a : "?";
        const b = typeof ev.b === "string" ? ev.b : "?";
        const nonce = typeof ev.nonce === "string" ? ev.nonce : "?";
        summary = `${name} ${op} a=${a} b=${b} nonce=${nonce}${handle ? ` handle=${short(handle, 10)}` : ""}`;
      } else if (name === "OpFulfilled") {
        const result = typeof ev.result === "string" ? ev.result : "?";
        summary = `${name} result=${result}${handle ? ` handle=${short(handle, 10)}` : ""}`;
      } else {
        summary = `${name}${handle ? ` handle=${short(handle, 10)}` : ""}`;
      }
    }

    return (
      <div className="event">
        <div className="meta">
          <span>{ts}</span>
          <span className="tag">on-chain</span>
        </div>
        <div className="small mono">{summary}</div>
        <div className="small mono">{`slot=${item.slot} sig=${sigShort}`}</div>
        <details className="details">
          <summary className="small">details</summary>
          <pre className="details-pre">{JSON.stringify(ev, null, 2)}</pre>
        </details>
      </div>
    );
  }
  return null;
});

type WsIncoming =
  | {
      type: "chain.event";
      ts: number;
      slot: number;
      signature: string;
      event: unknown;
    }
  | { type: "coprocessor.seen"; ts: number; handle: string }
  | { type: "coprocessor.compute"; ts: number; handle: string; result: string }
  | {
      type: "coprocessor.fulfill_sent";
      ts: number;
      handle: string;
      signature: string;
    }
  | {
      type: "coprocessor.ready";
      ts: number;
      programId: string;
      coprocessor: string;
      rpcUrl: string;
    };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function decodeWsMessage(v: unknown): WsIncoming | null {
  if (!isRecord(v) || typeof v.type !== "string") return null;
  const ts = typeof v.ts === "number" ? v.ts : Date.now();

  if (v.type === "chain.event") {
    if (typeof v.slot !== "number") return null;
    if (typeof v.signature !== "string") return null;
    return {
      type: "chain.event",
      ts,
      slot: v.slot,
      signature: v.signature,
      event: v.event,
    };
  }

  if (v.type === "coprocessor.seen") {
    if (typeof v.handle !== "string") return null;
    return { type: "coprocessor.seen", ts, handle: v.handle };
  }

  if (v.type === "coprocessor.compute") {
    if (typeof v.handle !== "string") return null;
    if (typeof v.result !== "string") return null;
    return {
      type: "coprocessor.compute",
      ts,
      handle: v.handle,
      result: v.result,
    };
  }

  if (v.type === "coprocessor.fulfill_sent") {
    if (typeof v.handle !== "string") return null;
    if (typeof v.signature !== "string") return null;
    return {
      type: "coprocessor.fulfill_sent",
      ts,
      handle: v.handle,
      signature: v.signature,
    };
  }

  if (v.type === "coprocessor.ready") {
    if (typeof v.programId !== "string") return null;
    if (typeof v.coprocessor !== "string") return null;
    if (typeof v.rpcUrl !== "string") return null;
    return {
      type: "coprocessor.ready",
      ts,
      programId: v.programId,
      coprocessor: v.coprocessor,
      rpcUrl: v.rpcUrl,
    };
  }

  return null;
}
