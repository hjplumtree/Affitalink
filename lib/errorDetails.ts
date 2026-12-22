export function errorDetails(error: unknown) {
  if (typeof error !== "object" || error === null) return {};
  return error as { message?: string; type?: string; statusCode?: number; extra?: { status?: number } };
}
