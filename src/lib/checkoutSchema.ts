import { z } from "zod";

export const INDIAN_STATES = [
  "Andaman & Nicobar", "Andhra Pradesh", "Arunachal Pradesh", "Assam", "Bihar", "Chandigarh", "Chhattisgarh",
  "Dadra & Nagar Haveli and Daman & Diu", "Delhi", "Goa", "Gujarat", "Haryana", "Himachal Pradesh", "Jammu and Kashmir",
  "Jharkhand", "Karnataka", "Kerala", "Ladakh", "Lakshadweep", "Madhya Pradesh", "Maharashtra", "Manipur", "Meghalaya",
  "Mizoram", "Nagaland", "Odisha", "Puducherry", "Punjab", "Rajasthan", "Sikkim", "Tamil Nadu", "Telangana", "Tripura",
  "Uttar Pradesh", "Uttarakhand", "West Bengal",
] as const;

const text = (max: number) => z.string().trim().min(1).max(max);
const optText = (max: number) => z.string().trim().max(max).optional().or(z.literal("")).transform((v) => v || undefined);

/** Body accepted by POST /api/checkout/create. The price is NOT part of it. */
export const CheckoutSchema = z.object({
  bracelet: z.string().max(60),
  wearer: z.object({
    firstName: text(60),
    lastName: optText(60),
    /** The quick order asks the birth date after payment */
    day: z.number().int().min(1).max(31).optional(),
    month: z.number().int().min(1).max(12).optional(),
    year: z.number().int().min(1920).max(2100).optional(),
    /** The quick order asks this after payment */
    gender: z.enum(["female", "male", "other"]).optional(),
    wrist: z.string().max(20),
  }),
  /** Every bracelet purpose in the cart: up to 5 bracelets with 3 purposes each */
  intentions: z.array(z.string().max(60)).max(15),
  focus: optText(160),
  isGift: z.boolean(),
  giftNote: optText(240),
  contact: z.object({
    deliveryName: text(80),
    mobile: z.string().regex(/^[6-9]\d{9}$/, "Enter a 10-digit Indian mobile number"),
    email: z.string().trim().email().max(120).optional().or(z.literal("")).transform((v) => v || undefined),
  }),
  /** The quick order asks the address after payment */
  address: z.object({
    line1: text(120),
    line2: optText(120),
    landmark: optText(80),
    city: text(60),
    state: z.enum(INDIAN_STATES),
    pincode: z.string().regex(/^[1-9]\d{5}$/, "Enter a 6-digit PIN code"),
  }).optional(),
  consent: z.literal(true),
  marketing: z.boolean(),
  utm: z.record(z.string().max(60), z.string().max(100)).optional(),
  coupon: z.string().trim().max(40).optional(),
  /** Extra purposes in the same bracelet (bracelet slugs), priced on the server. */
  extras: z.array(z.string().max(60)).max(2).optional(),
  /** The whole cart (several bracelets, one payment). When sent, it replaces bracelet + extras. */
  items: z
    .array(z.object({ bracelet: z.string().max(60), extras: z.array(z.string().max(60)).max(2).optional() }))
    .min(1)
    .max(5)
    .optional(),
  /** Language the customer is using, for messages only */
  lang: z.enum(["en", "hi", "hn"]).optional(),
  /** "quick" = one-screen order; reading details follow after payment */
  source: z.enum(["quick", "reading"]).optional(),
});

/** POST /api/order/details: what the customer adds after paying for a quick order. */
export const DetailsSchema = z.object({
  orderId: z.string().regex(/^order_[A-Za-z0-9]{6,40}$/),
  isGift: z.boolean().optional(),
  wearer: z
    .object({
      firstName: text(60),
      lastName: optText(60),
      day: z.number().int().min(1).max(31),
      month: z.number().int().min(1).max(12),
      year: z.number().int().min(1920).max(2100),
    })
    .optional(),
  gender: z.enum(["female", "male", "other"]).optional(),
  wrist: optText(20),
  deliveryName: optText(80),
  address: z
    .object({
      line1: text(120),
      line2: optText(120),
      city: text(60),
      state: z.enum(INDIAN_STATES),
      pincode: z.string().regex(/^[1-9]\d{5}$/),
    })
    .optional(),
  focus: optText(160),
  note: optText(500),
  marketing: z.boolean().optional(),
  lang: z.enum(["en", "hi", "hn"]).optional(),
});

export const UpgradeSchema = z.object({
  /** The paid order's Razorpay order id: only the buyer's browser has it. */
  orderId: z.string().regex(/^order_[A-Za-z0-9]{6,40}$/),
  add: z.array(z.string().max(60)).min(1).max(2),
  lang: z.enum(["en", "hi", "hn"]).optional(),
});

export type CheckoutInput = z.input<typeof CheckoutSchema>;

export const VerifySchema = z.object({
  razorpay_order_id: z.string().regex(/^order_[A-Za-z0-9]{6,40}$/),
  razorpay_payment_id: z.string().regex(/^pay_[A-Za-z0-9]{6,40}$/),
  razorpay_signature: z.string().regex(/^[a-f0-9]{64}$/),
});
