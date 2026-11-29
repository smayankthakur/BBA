import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { LangProvider } from "../LangProvider";
import { uiFor } from "@/lib/i18n/ui";
import { formatINR } from "@/lib/format";
import QuickOrder from "./QuickOrder";
import type { QuickData } from "./types";

const ui = uiFor("en");
const q = ui.quick;
const u = ui.funnel;

const product = (slug: string, title: string, priceInr = 1200) => ({
  slug,
  title,
  blurb: `${title} blurb`,
  priceInr,
  photo: null,
  listA: [],
  sphere: { color: "#333333", shade: "#111111", gloss: "#ffffff" },
});

const PRODUCTS = [
  product("alpha", "Alpha Bracelet"),
  product("beta", "Beta Bracelet"),
  product("gamma", "Gamma Bracelet"),
  product("delta", "Delta Bracelet"),
  product("epsilon", "Epsilon Bracelet"),
  product("zeta", "Zeta Bracelet"),
];

const DATA = {
  products: PRODUCTS,
  tiers: [1200, 1800, 2400],
  minDays: 3,
  maxDays: 5,
  trust: { shipping: "Shipping", payment: "Payment" },
  mulank: [],
  waPhone: "919999999999",
  payEnabled: true,
} as unknown as QuickData;

const PAYMENT = { razorpay_order_id: "order_1", razorpay_payment_id: "pay_1", razorpay_signature: "sig" };
const CREATE = { orderId: "order_1", keyId: "rzp_test_x", amount: 120000, currency: "INR", ref: "BBA-TEST01" };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** Routes the sheet's requests. `verify` answers in order; each call shifts one response off. */
function installFetch(verify: Response[] = [], coupon?: (code: string) => Promise<Response>) {
  const calls: string[] = [];
  const fetchMock = vi.fn(async (url: string) => {
    calls.push(url);
    if (url.includes("/api/checkout/create")) return json(CREATE);
    if (url.includes("/api/checkout/verify")) return verify.shift() ?? json({ error: "no response" }, 500);
    if (url.includes("/api/checkout/coupon")) return coupon ? coupon("") : json({ ok: false, error: "no" }, 400);
    return json({}, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, fetchMock };
}

/** Fake Razorpay: remembers the options the sheet passes so a test can fire the payment handler. */
function installRazorpay() {
  const state: { opts?: { handler: (r: typeof PAYMENT) => Promise<void> } } = {};
  class FakeRazorpay {
    constructor(opts: { handler: (r: typeof PAYMENT) => Promise<void> }) {
      state.opts = opts;
    }
    on() {}
    open() {}
  }
  (window as unknown as { Razorpay: unknown }).Razorpay = FakeRazorpay;
  return state;
}

function renderSheet() {
  return render(
    <LangProvider lang="en" ui={ui}>
      <QuickOrder data={DATA} />
    </LangProvider>,
  );
}

function openSheet(slug: string) {
  act(() => {
    window.dispatchEvent(new CustomEvent("bba:order", { detail: { slug } }));
  });
}

/** Fills step 1 with a name and a mobile number, then submits (starts the payment). */
async function payFor(rz: ReturnType<typeof installRazorpay>) {
  fireEvent.change(screen.getByLabelText(q.yourName, { exact: false }), { target: { value: "Asha Rao" } });
  fireEvent.change(screen.getByLabelText(q.mobile, { exact: false }), { target: { value: "9876543210" } });
  fireEvent.submit(document.querySelector("form.qo-form")!);
  await waitFor(() => expect(rz.opts).toBeDefined());
}

// jsdom has no element scrolling; the sheet scrolls its body to the top on each step.
Element.prototype.scrollTo = () => {};

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState({}, "", "/");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (window as unknown as { Razorpay?: unknown }).Razorpay;
});

describe("QuickOrder: payment confirmation (CLICK-PATH-003)", () => {
  it("does not offer a second payment after a captured payment fails to confirm", async () => {
    const rz = installRazorpay();
    const { calls } = installFetch([json({ error: "later" }, 502), json({ ok: true })]);
    renderSheet();
    openSheet("alpha");
    await payFor(rz);

    await act(() => rz.opts!.handler(PAYMENT));

    // The unconfirmed state offers a retry of the same payment, not a new order.
    await screen.findByRole("button", { name: q.payRetry });
    expect(document.querySelector('form.qo-form button[type="submit"]')).toBeNull();
    expect(calls.filter((c) => c.includes("/api/checkout/create"))).toHaveLength(1);
  });

  it("retries confirmation of the same payment and then records the order", async () => {
    const rz = installRazorpay();
    const { calls } = installFetch([json({ error: "later" }, 502), json({ ok: true })]);
    renderSheet();
    openSheet("alpha");
    await payFor(rz);
    await act(() => rz.opts!.handler(PAYMENT));

    fireEvent.click(await screen.findByRole("button", { name: q.payRetry }));

    await waitFor(() => expect(document.querySelector(".qo-after")).not.toBeNull());
    expect(calls.filter((c) => c.includes("/api/checkout/verify"))).toHaveLength(2);
    expect(calls.filter((c) => c.includes("/api/checkout/create"))).toHaveLength(1);
  });
});

describe("QuickOrder: deep link with a saved cart (CLICK-PATH-002)", () => {
  it("focuses a bracelet already in the saved cart instead of adding it twice", async () => {
    installFetch();
    localStorage.setItem("bba_cart", JSON.stringify([{ slug: "alpha", extras: [] }]));
    window.history.replaceState({}, "", "/?order=alpha");

    renderSheet();
    await act(() => new Promise((r) => setTimeout(r, 120)));

    expect(document.querySelectorAll(".qo-cart-list li")).toHaveLength(1);
  });
});

describe("QuickOrder: reopening after payment (CLICK-PATH-001)", () => {
  it("keeps the unfinished paid order and does not add a new bracelet to the cart", async () => {
    const rz = installRazorpay();
    installFetch([json({ ok: true })]);
    renderSheet();
    openSheet("alpha");
    await payFor(rz);
    await act(() => rz.opts!.handler(PAYMENT));
    await waitFor(() => expect(document.querySelector(".qo-after")).not.toBeNull());

    // Close the details form, then click "Order" on another bracelet.
    fireEvent.click(document.querySelector<HTMLButtonElement>("button.qo-close")!);
    openSheet("beta");

    expect(localStorage.getItem("bba_cart")).toBeNull();
    expect(document.querySelector(".qo-after")).not.toBeNull();
  });
});

describe("QuickOrder: coupon responses out of order (CLICK-PATH-004)", () => {
  it("shows the total for the latest cart when an older coupon response arrives last", async () => {
    type Pending = { resolve: (r: Response) => void };
    const pending: Pending[] = [];
    const couponReply = () => new Promise<Response>((resolve) => pending.push({ resolve }));
    // First coupon call answers at once (so the coupon is set); later calls wait for the test.
    let first = true;
    installFetch([], async () => {
      if (first) {
        first = false;
        return json({ ok: true, code: "SAVE", discountInr: 100, totalInr: 1100 });
      }
      return couponReply();
    });
    localStorage.setItem("bba_cart", JSON.stringify([{ slug: "alpha", extras: [] }]));
    renderSheet();
    openSheet("alpha");

    // Apply a coupon for the one-bracelet cart.
    fireEvent.click(screen.getByRole("button", { name: u.haveCoupon }));
    fireEvent.change(screen.getByLabelText(u.couponLabel, { exact: false }), { target: { value: "SAVE" } });
    fireEvent.click(screen.getByRole("button", { name: u.apply }));
    await waitFor(() => expect(document.querySelector(".qo-pay")!.textContent).toContain(formatINR(1100)));

    // Change the cart twice while the coupon calls are still in flight.
    // Add Beta (request 1 for [Alpha, Beta]), then remove it again (request 2 for [Alpha]).
    fireEvent.click(screen.getByRole("button", { name: q.cart.addAnother }));
    fireEvent.click(screen.getByText("Beta Bracelet", { selector: "b" }));
    const items = document.querySelectorAll(".qo-cart-list li");
    fireEvent.click(within(items[1] as HTMLElement).getByRole("button", { name: q.cart.remove }));

    // Two requests are pending. The later one (cart [Alpha]) answers first, the older one last.
    await waitFor(() => expect(pending).toHaveLength(2));
    pending[1].resolve(json({ ok: true, code: "SAVE", discountInr: 100, totalInr: 1100 }));
    await act(() => new Promise((r) => setTimeout(r, 0)));
    pending[0].resolve(json({ ok: true, code: "SAVE", discountInr: 300, totalInr: 2300 }));
    await act(() => new Promise((r) => setTimeout(r, 20)));

    expect(document.querySelector(".qo-pay")!.textContent).toContain(formatINR(1100));
    expect(document.querySelector(".qo-pay")!.textContent).not.toContain(formatINR(2300));
  });
});

describe("QuickOrder: full cart (CLICK-PATH-005)", () => {
  it("explains why a sixth bracelet cannot be added", async () => {
    installFetch();
    const five = PRODUCTS.slice(0, 5).map((p) => ({ slug: p.slug, extras: [] }));
    localStorage.setItem("bba_cart", JSON.stringify(five));
    renderSheet();
    openSheet("alpha");

    openSheet("zeta");

    // The purpose picker opens, and it says the order is full.
    expect(document.querySelector(".qo-purposes")).not.toBeNull();
    expect(document.querySelector(".qo-purposes")!.parentElement!.textContent).toContain(q.cart.full);
  });
});
