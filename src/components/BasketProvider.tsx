"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { Menu } from "@/lib/menu";
import { MAX_QUANTITY, priceBasket, pricingMenuFrom, sameChoices, type BasketLine, type Choices, type PricingMenu } from "@/lib/pricing";
import { ItemSheet } from "./ItemSheet";

export type OrderType = "collect" | "table" | "book" | "delivery";
export const ORDER_TYPES: { key: OrderType; label: string }[] = [
  { key: "collect", label: "Collect" },
  { key: "table", label: "Table" },
  { key: "book", label: "Book" },
  { key: "delivery", label: "Delivery" },
];

export type TableRef = { token: string; number: number };
/** Only the address text is kept; distance and fee are always worked out again on the server. */
export type DeliveryRef = { label: string };
type BasketState = { lines: BasketLine[]; orderType: OrderType; table?: TableRef; delivery?: DeliveryRef };

type BasketContextValue = BasketState & {
  ready: boolean;
  pricing: PricingMenu;
  deliveryMinPence: number;
  setOrderType: (t: OrderType) => void;
  setDelivery: (d: DeliveryRef | undefined) => void;
  addLine: (itemCode: string, choices: Choices, quantity: number) => void;
  setQuantity: (id: string, quantity: number) => void;
  removeLine: (id: string) => void;
  clear: () => void;
  openItem: (code: string | null) => void;
};

const BasketContext = createContext<BasketContextValue | null>(null);
export const useBasket = () => useContext(BasketContext);

const STORAGE_KEY = "jc-basket-v1";
const newId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

function load(): BasketState | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as BasketState;
    if (!Array.isArray(parsed.lines)) return null;
    const table = parsed.table && typeof parsed.table.token === "string" && typeof parsed.table.number === "number" ? parsed.table : undefined;
    const delivery = parsed.delivery && typeof parsed.delivery.label === "string" ? { label: parsed.delivery.label.slice(0, 200) } : undefined;
    return { lines: parsed.lines, orderType: ORDER_TYPES.some((t) => t.key === parsed.orderType) ? parsed.orderType : "collect", table, delivery };
  } catch {
    return null;
  }
}

function store(state: BasketState) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Private mode or storage full: the basket still works until the page is closed.
  }
}

/** Called by a table's QR link: remember the table and switch to ordering at the table. */
export function saveTable(table: TableRef) {
  const current = load() ?? { lines: [], orderType: "collect" as OrderType };
  store({ ...current, orderType: "table", table });
}

/** Called after a successful payment: empty the basket but keep the order type and table. */
export function clearSavedBasket() {
  const current = load();
  if (current) store({ ...current, lines: [] });
}

/** Holds the basket on this phone (item codes, choices and quantities only; prices always come from the menu). */
export function BasketProvider({ menu, children }: { menu: Pick<Menu, "categories" | "groups" | "deliveryMinPence">; children: React.ReactNode }) {
  const pricing = useMemo(() => pricingMenuFrom(menu), [menu]);
  const [state, setState] = useState<BasketState>({ lines: [], orderType: "collect" });
  const [ready, setReady] = useState(false);
  const [openCode, setOpenCode] = useState<string | null>(null);

  useEffect(() => {
    const saved = load();
    if (saved) setState(saved);
    setReady(true);
  }, []);

  useEffect(() => {
    if (ready) store(state);
  }, [state, ready]);

  const addLine = useCallback((itemCode: string, choices: Choices, quantity: number) => {
    setState((s) => {
      const same = s.lines.find((l) => l.itemCode === itemCode && sameChoices(l.choices, choices));
      if (same) {
        return { ...s, lines: s.lines.map((l) => (l === same ? { ...l, quantity: Math.min(MAX_QUANTITY, l.quantity + quantity) } : l)) };
      }
      return { ...s, lines: [...s.lines, { id: newId(), itemCode, choices, quantity }] };
    });
  }, []);

  const setOrderType = useCallback((orderType: OrderType) => setState((s) => ({ ...s, orderType })), []);
  const setDelivery = useCallback((delivery: DeliveryRef | undefined) => setState((s) => ({ ...s, delivery })), []);
  const setQuantity = useCallback(
    (id: string, quantity: number) =>
      setState((s) => ({ ...s, lines: s.lines.map((l) => (l.id === id ? { ...l, quantity: Math.max(1, Math.min(MAX_QUANTITY, quantity)) } : l)) })),
    [],
  );
  const removeLine = useCallback((id: string) => setState((s) => ({ ...s, lines: s.lines.filter((l) => l.id !== id) })), []);
  const clear = useCallback(() => setState((s) => ({ ...s, lines: [] })), []);

  const value = useMemo<BasketContextValue>(
    () => ({
      ...state,
      ready,
      pricing,
      deliveryMinPence: menu.deliveryMinPence,
      setOrderType,
      setDelivery,
      addLine,
      setQuantity,
      removeLine,
      clear,
      openItem: setOpenCode,
    }),
    [state, ready, pricing, menu.deliveryMinPence, setOrderType, setDelivery, addLine, setQuantity, removeLine, clear],
  );

  const openItem = openCode ? pricing.items[openCode] : undefined;
  return (
    <BasketContext.Provider value={value}>
      {children}
      {openItem && <ItemSheet key={openItem.code} item={openItem} />}
    </BasketContext.Provider>
  );
}

/** Basket summary from the menu on this page, for the bar. The basket page re-prices on the server. */
export function useBasketSummary() {
  const basket = useBasket();
  return useMemo(() => {
    if (!basket) return { itemCount: 0, subtotalPence: 0 };
    const priced = priceBasket(basket.pricing, basket.lines);
    return { itemCount: priced.itemCount, subtotalPence: priced.subtotalPence };
  }, [basket]);
}
