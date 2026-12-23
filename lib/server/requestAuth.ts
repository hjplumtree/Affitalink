import type { NextApiRequest } from "next";
import { getSupabaseServerClient } from "./supabase.ts";

type RequestContext = { user: { id: string }; workspaceId: string };
let testResolver: ((req: NextApiRequest) => RequestContext | Promise<RequestContext>) | null = null;

function getBearerToken(req: NextApiRequest) {
  const header = req.headers?.authorization || req.headers?.Authorization || "";
  if (typeof header !== "string" || !header.startsWith("Bearer ")) {
    return null;
  }
  return header.slice("Bearer ".length).trim();
}

async function resolveRequestContext(req: NextApiRequest): Promise<RequestContext> {
  if (testResolver) {
    return testResolver(req);
  }
  const token = getBearerToken(req);
  if (!token) {
    throw Object.assign(new Error("Authentication required"), { statusCode: 401 });
  }

  const supabase = getSupabaseServerClient();
  const userResult = await supabase.auth.getUser(token);
  if (userResult.error || !userResult.data?.user) {
    throw Object.assign(new Error("Invalid session"), { statusCode: 401 });
  }

  const user = userResult.data.user;
  const workspaceResult = await supabase
    .from("workspaces")
    .select("id")
    .eq("owner_user_id", user.id)
    .maybeSingle();

  if (workspaceResult.error) {
    throw Object.assign(new Error(workspaceResult.error.message), { statusCode: 500 });
  }

  if (!workspaceResult.data) {
    throw Object.assign(new Error("No workspace found for this user"), { statusCode: 403 });
  }

  return {
    user,
    workspaceId: workspaceResult.data.id,
  };
}

export { resolveRequestContext };

export function setRequestContextResolverForTests(resolver: typeof testResolver) {
  testResolver = resolver;
}
