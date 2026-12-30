export async function hashCanonical(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2,"0")).join("");
}

export function modifiedCanonical(original: string) {
  const copy: unknown = JSON.parse(original);
  if (!Array.isArray(copy) || copy[0] !== "ledgershield-report-v1" ||
      !Number.isInteger(copy[3]) || copy[3] < 0 || copy[3] > 10000) {
    throw new Error("The report format could not be verified.");
  }
  copy[3] = (copy[3] + 1) % 10001;
  return JSON.stringify(copy);
}
