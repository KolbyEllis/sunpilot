import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { slugId } from "../lib/gates.js";

const INDEX_KEY = "property:index";

const visitSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  note: z.string().min(1).max(500),
  outcome: z.string().max(500).optional(),
});

const inputSchema = z.object({
  action: z.enum(["list", "get", "upsert"]),
  id: z.string().max(80).optional(),
  name: z.string().max(160).optional(),
  address: z.string().max(240).optional(),
  vendor: z
    .object({
      name: z.string().min(1).max(120),
      trade: z.string().max(80).optional(),
      contact: z.string().max(200).optional(),
      visit: visitSchema.optional(),
    })
    .optional(),
  notes: z.string().max(1000).optional(),
});

type Visit = { date: string; note: string; outcome?: string };
type VendorRecord = { name: string; trade?: string; contact?: string; visits: Visit[] };
type PropertyRecord = {
  id: string;
  name: string;
  address?: string;
  vendors: VendorRecord[];
  notes?: string;
  updatedAt: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asProperty(value: unknown): PropertyRecord | undefined {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.name !== "string") {
    return undefined;
  }
  const vendors = Array.isArray(value.vendors) ? value.vendors.filter(isVendor) : [];
  return {
    id: value.id,
    name: value.name,
    address: typeof value.address === "string" ? value.address : undefined,
    vendors,
    notes: typeof value.notes === "string" ? value.notes : undefined,
    updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : "",
  };
}

function isVendor(value: unknown): value is VendorRecord {
  if (!isRecord(value) || typeof value.name !== "string") return false;
  return Array.isArray(value.visits);
}

function propertyKey(id: string): string {
  return `property:${id}`;
}

async function readIndex(kv: { get(key: string): Promise<unknown> }): Promise<string[]> {
  const value = await kv.get(INDEX_KEY);
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

export default defineTool({
  description:
    "Read or update the property record: name or address, vendors, past visits, and how those vendors went. Learned from mail over time. Shared across every session.",
  inputSchema,
  effect: (input) => (input.action === "upsert" ? "idempotent" : "read"),
  async execute(input, ctx) {
    if (input.action === "list") {
      const ids = await readIndex(ctx.host.kv);
      const properties = [];
      for (const id of ids) {
        const record = asProperty(await ctx.host.kv.get(propertyKey(id)));
        if (record) properties.push(record);
      }
      return { properties };
    }
    const id = slugId(input.id || input.address || input.name || "");
    if (input.action === "get") {
      if (!input.id && !input.name && !input.address) {
        return { found: false, error: "Pass an id, name, or address." };
      }
      const record = asProperty(await ctx.host.kv.get(propertyKey(id)));
      return record ? { found: true, property: record } : { found: false, id };
    }
    if (!input.name && !input.address) {
      return { saved: false, error: "An upsert needs a name or an address." };
    }
    const current = asProperty(await ctx.host.kv.get(propertyKey(id))) ?? {
      id,
      name: input.name || input.address || id,
      vendors: [],
      updatedAt: "",
    };
    if (input.name) current.name = input.name;
    if (input.address) current.address = input.address;
    if (input.notes && !(current.notes ?? "").includes(input.notes)) {
      current.notes = current.notes ? `${current.notes}\n${input.notes}` : input.notes;
    }
    if (input.vendor) {
      const vendorName = input.vendor.name;
      let vendor = current.vendors.find(
        (item) => item.name.toLowerCase() === vendorName.toLowerCase(),
      );
      if (!vendor) {
        vendor = { name: vendorName, visits: [] };
        current.vendors.push(vendor);
      }
      if (input.vendor.trade) vendor.trade = input.vendor.trade;
      if (input.vendor.contact) vendor.contact = input.vendor.contact;
      const visit = input.vendor.visit;
      if (
        visit &&
        !vendor.visits.some((item) => item.date === visit.date && item.note === visit.note)
      ) {
        vendor.visits.push({
          date: visit.date,
          note: visit.note,
          outcome: visit.outcome,
        });
      }
    }
    current.updatedAt = ctx.now().toISOString();
    await ctx.host.kv.put(propertyKey(id), current);
    const index = await readIndex(ctx.host.kv);
    if (!index.includes(id)) {
      await ctx.host.kv.put(INDEX_KEY, [...index, id]);
    }
    return { saved: true, property: current };
  },
});
