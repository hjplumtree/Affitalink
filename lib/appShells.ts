const PUBLIC_EXACT_ROUTES = new Set(["/login"]);

function isPublicShellRoute(pathname: string) {
  if (!pathname) return false;
  return PUBLIC_EXACT_ROUTES.has(pathname);
}

function getShellForPath(pathname: string) {
  return isPublicShellRoute(pathname) ? "public" : "dashboard";
}

export {
  getShellForPath,
};
