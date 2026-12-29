// AWAI-4808: what Awai OS targets share and where they differ, read from android/desktop/products.json.
// The Python stagers read the same file; this is the typed reader for the OSDK programs.
import { readFileSync } from "node:fs";

export type ProductApp = { id: string; package: string; module: string; shipCriterion?: boolean; unitProbe?: boolean; serviceOnly?: string; note?: string };
export type ProductTarget = {
  id: string; arch: string; abi: string;
  /** Radeon, Realtek and Intel NIC drivers, firmware and labels. Never true for a target that is not x86_64. */
  pcHardware: boolean;
  product: string; deviceTree: string; productMakefile: string; shipProfile: string;
};
export type Products = { schema: "awai.os-products.v1"; home: ProductApp; apps: ProductApp[]; defaultTarget: string; targets: ProductTarget[] };

export const PRODUCTS_FILE = new URL("../../products.json", import.meta.url);
const ABI: Record<string, string> = { x86_64: "x86_64", arm64: "arm64-v8a" };

/** Every reason the product list cannot be used; an empty list means it can. */
export function productErrors(p: Products): string[] {
  const errors: string[] = [];
  if (p.schema !== "awai.os-products.v1") errors.push("unknown schema");
  const twice = (label: string, values: string[]) => {
    for (const v of new Set(values.filter((x, i) => values.indexOf(x) !== i))) errors.push(`${label} ${v} is listed twice`);
  };
  const apps = [p.home, ...p.apps];
  for (const key of ["id", "package", "module"] as const) twice(`app ${key}`, apps.map((a) => a[key]));
  for (const key of ["id", "product", "shipProfile"] as const) twice(`target ${key}`, p.targets.map((t) => t[key]));
  if (!p.targets.some((t) => t.id === p.defaultTarget)) errors.push(`default target ${p.defaultTarget} is not listed`);
  for (const t of p.targets) {
    if (ABI[t.arch] !== t.abi) errors.push(`${t.id}: arch ${t.arch} does not go with ABI ${t.abi}`);
    if (typeof t.pcHardware !== "boolean") errors.push(`${t.id}: pcHardware must be true or false`);
    if (t.pcHardware && t.arch !== "x86_64") errors.push(`${t.id}: PC drivers and firmware are for x86_64 only`);
    for (const key of ["product", "deviceTree", "productMakefile", "shipProfile"] as const) if (!t[key]) errors.push(`${t.id}: ${key} is missing`);
  }
  return errors;
}

export function loadProducts(file: string | URL = PRODUCTS_FILE, read = (f: string | URL) => readFileSync(f, "utf8")): Products {
  const products = JSON.parse(read(file)) as Products;
  const errors = productErrors(products);
  if (errors.length > 0) throw new Error(`products.json: ${errors.join("; ")}`);
  return products;
}
